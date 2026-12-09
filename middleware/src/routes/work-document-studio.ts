// The document studio's routes (lib/document-studio.ts), under /api/graph in Work.
//
//   GET   /document-templates                                  the gallery
//   POST  /projects/:projectId/workspace-documents/draft       an instruction or a template → a drafted page, opened ready to edit
//   GET   /projects/:projectId/workspace-documents/studio      each page's stage, open comments and reviewers, for the Docs table
//   GET   /documents/:id/studio                                stage, sources, comments, reviews, versions, the people who can review
//   POST  /documents/:id/assist                                a selection + an action → a suggestion (nothing is written)
//   POST  /documents/:id/comments                              a comment on a quote
//   POST  /documents/:id/comments/:commentId/replies           a reply
//   PATCH /documents/:id/comments/:commentId                   resolve or reopen
//   POST  /documents/:id/reviews                               ask someone for a review by a date (a bell for them, a row in their My work)
//   PATCH /documents/:id/reviews/:reviewId                     the reviewer approves or asks for changes
//   PATCH /documents/:id/stage                                 draft / in review / approved
//   POST  /documents/:id/versions                              name a version
//   POST  /documents/:id/versions/:versionId/restore           put a version back (the current text is kept as a version first)
//   GET   /documents/:id/export.md                             the page as Markdown
//   GET   /document-reviews/mine                               reviews waiting on the caller
//   GET   /workspace-documents/search?q=                       pages found by their words
//
// Who: reading is anyone in Work who reads the initiative; writing (drafting,
// comments, reviews, versions) is the same rule as writing the page
// (work-documents.ts pageAuthority + the initiative's own people), except that
// a reviewer always answers their own review request.

import { Router, type Request } from 'express';
import { AppError, asyncHandler, ValidationError } from '../lib/async-handler.js';
import { currentLiveSession } from '../lib/live-principal.js';
import { isAllowed } from '../lib/authz.js';
import { requireInitiativeScope } from '../lib/initiative-scope.js';
import { getProject } from '../providers/projects.js';
import { getUser, listUsers } from '../providers/identity.js';
import { getWorkItem } from '../providers/work-items.js';
import { notify } from '../lib/social-notify.js';
import { notifyWorkGraphChanged } from '../lib/work-graph/live.js';
import { clock } from '../mock/core/index.js';
import { createWorkspaceDocument, getWorkspaceDocument, listWorkspaceDocuments, updateWorkspaceDocument, WORKSPACE_MARKDOWN_MAX } from '../providers/work-documents.js';
import {
  DOCUMENT_TEMPLATES, actionFor, addVersion, assist, draftDocument, stageLabel, studioFor, studioStates,
  type AssistAction, type DocumentStage, type DocumentTemplateId,
} from '../lib/document-studio.js';
import type { Session } from '../lib/session.js';
import { randomUUID } from 'node:crypto';

export const workDocumentStudioRouter = Router();

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(value)) throw new ValidationError('Invalid resource id');
  return value;
}
function text(value: unknown, field: string, max: number, required = true): string {
  if (value === undefined || value === null || value === '') { if (required) throw new ValidationError(`${field} is required`); return ''; }
  if (typeof value !== 'string' || value.length > max) throw new ValidationError(`${field} is text up to ${max} characters`);
  return value;
}
async function reader(source: Session | undefined): Promise<Session> {
  if (!source) throw new AppError(401, 'Unauthenticated');
  const session = await currentLiveSession(source);
  if (session.tenant !== 'orgiq') throw new AppError(403, 'Documents live in a Work workspace');
  return session;
}
async function writer(req: Request, res: Parameters<typeof requireInitiativeScope>[1], projectId: string, action: string): Promise<Session | null> {
  const session = await reader(req.session);
  if (!await isAllowed({ sub: session.sub, tenant: session.tenant, role: session.role }, 'ViewWorkItems')) throw new AppError(403, 'Your role cannot write pages in initiatives');
  if (!await requireInitiativeScope(req, res, projectId, { action })) return null;
  return session;
}
async function nameOf(sub: string): Promise<string> { return (await getUser(sub).catch(() => null))?.displayName ?? 'Someone'; }
async function page(documentId: string) {
  const doc = await getWorkspaceDocument(id(documentId));
  if (!doc || doc.kind !== 'page') throw new AppError(404, 'Page not found');
  return doc;
}
const docHref = (documentId: string) => `/iq/documents/${encodeURIComponent(documentId)}`;
const view = (documentId: string) => {
  const s = studioFor(documentId);
  return { ...s, stageLabel: stageLabel(s.stage), openComments: s.comments.filter(c => !c.resolved).length,
    versions: [...s.versions].reverse().map(v => ({ ...v })) };
};

workDocumentStudioRouter.get('/document-templates', asyncHandler(async (req, res) => {
  await reader(req.session);
  res.json({ templates: DOCUMENT_TEMPLATES });
}));

workDocumentStudioRouter.post('/projects/:projectId/workspace-documents/draft', asyncHandler(async (req, res) => {
  const projectId = id(req.params.projectId), body = (req.body ?? {}) as Record<string, unknown>;
  const instruction = text(body.instruction, 'instruction', 600, false).trim();
  const template = body.template === undefined || body.template === null ? null : String(body.template) as DocumentTemplateId;
  if (template && !DOCUMENT_TEMPLATES.some(t => t.id === template)) throw new ValidationError('Unknown template');
  if (!instruction && !template) throw new ValidationError('Say what to write, or pick a template');
  const workItemId = typeof body.workItemId === 'string' ? id(body.workItemId) : null;
  if (!await getProject(projectId)) throw new AppError(404, 'Initiative not found');
  if (workItemId) { const item = await getWorkItem(workItemId); if (!item || item.projectId !== projectId) throw new AppError(404, 'Work item not found on this initiative'); }
  const session = await writer(req, res, projectId, 'create documents');
  if (!session) return;
  const author = await nameOf(session.sub);
  if (template === 'blank' && !instruction) {
    const document = await createWorkspaceDocument({ projectId, workItemId, title: 'Untitled page', kind: 'page', markdown: '' }, session.sub);
    res.status(201).json({ projectId, document, note: 'A blank page.', sources: [] }); return;
  }
  const draft = await draftDocument(projectId, { instruction, template });
  if (!draft) throw new AppError(404, 'Initiative not found');
  const document = await createWorkspaceDocument({ projectId, workItemId, title: draft.title.slice(0, 200), kind: 'page', markdown: draft.markdown.slice(0, WORKSPACE_MARKDOWN_MAX) }, session.sub);
  const state = studioFor(document.id);
  Object.assign(state, { template: draft.template, instruction: instruction || null, sources: draft.sources });
  addVersion(document.id, { label: 'Drafted by the agent', title: document.title, markdown: document.markdown, authorName: `Drafting agent, for ${author}` });
  void notifyWorkGraphChanged(projectId, 'work-document');
  res.status(201).json({ projectId, document, note: draft.note, sources: draft.sources });
}));

workDocumentStudioRouter.get('/projects/:projectId/workspace-documents/studio', asyncHandler(async (req, res) => {
  await reader(req.session);
  const docs = await listWorkspaceDocuments(id(req.params.projectId));
  const rows = Object.fromEntries(docs.map(d => {
    const s = studioFor(d.id);
    return [d.id, { stage: s.stage, stageLabel: stageLabel(s.stage), openComments: s.comments.filter(c => !c.resolved).length,
      reviewers: s.reviews.filter(r => r.state === 'requested').map(r => r.reviewerName), template: s.template }];
  }));
  res.set('Cache-Control', 'no-store').json({ studio: rows });
}));

workDocumentStudioRouter.get('/documents/:documentId/studio', asyncHandler(async (req, res) => {
  const session = await reader(req.session);
  const doc = await page(req.params.documentId as string);
  const project = await getProject(doc.projectId);
  const contributors = new Set([project?.ownerId, ...(project?.contributors ?? []).map(c => c.personId)].filter(Boolean) as string[]);
  const users = (await listUsers().catch(() => [])).filter(u => (u.grants.orgiq?.length ?? 0) > 0 && u.id !== session.sub);
  const reviewers = users.map(u => ({ id: u.id, name: u.displayName, onInitiative: !!u.personId && contributors.has(u.personId) }))
    .sort((a, b) => Number(b.onInitiative) - Number(a.onInitiative) || a.name.localeCompare(b.name));
  res.set('Cache-Control', 'no-store').json({ ...view(doc.id), projectId: doc.projectId, projectName: project?.name ?? null, reviewers,
    me: session.sub, deckHref: `/iq/decks/new?${new URLSearchParams({ projectId: doc.projectId, documentId: doc.id })}` });
}));

workDocumentStudioRouter.post('/documents/:documentId/assist', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), body = (req.body ?? {}) as Record<string, unknown>;
  const instruction = text(body.instruction, 'instruction', 400, false);
  const action = (typeof body.action === 'string' ? body.action : actionFor(instruction)) as AssistAction | null;
  if (!action || !['tighten', 'table', 'numbers', 'missing', 'continue', 'summarize-comments'].includes(action)) {
    res.status(422).json({ error: 'The agent can tighten, make a table, add the numbers, say what is missing, continue from here or summarize the open comments. Try one of those.' }); return;
  }
  const selection = text(body.selection, 'selection', 20_000, false), markdown = text(body.markdown, 'markdown', WORKSPACE_MARKDOWN_MAX, false) || doc.markdown;
  if ((action === 'tighten' || action === 'table') && !selection.trim()) throw new ValidationError('Select the text to change first');
  const session = await writer(req, res, doc.projectId, 'edit documents');
  if (!session) return;
  const suggestion = await assist(doc.projectId, { action, selection, markdown, comments: studioFor(doc.id).comments });
  res.json({ suggestion: { id: `sg-${randomUUID().slice(0, 8)}`, ...suggestion } });
}));

workDocumentStudioRouter.post('/documents/:documentId/comments', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), body = (req.body ?? {}) as Record<string, unknown>;
  const quote = text(body.quote, 'quote', 2000, false), comment = text(body.body, 'body', 4000).trim();
  const session = await writer(req, res, doc.projectId, 'comment on documents');
  if (!session) return;
  const authorName = await nameOf(session.sub);
  studioFor(doc.id).comments.push({ id: `c-${randomUUID().slice(0, 8)}`, quote, body: comment, authorId: session.sub, authorName, createdAt: clock.nowIso(), resolved: false, resolvedBy: null, replies: [] });
  if (doc.createdBy !== session.sub) void notify([doc.createdBy], { type: 'system', title: `${authorName} commented on ${doc.title}`, body: comment.slice(0, 200), action: { href: docHref(doc.id), label: 'Open the page' }, payload: { tenant: 'orgiq', kind: 'document-comment', documentId: doc.id } });
  res.status(201).json(view(doc.id));
}));

workDocumentStudioRouter.post('/documents/:documentId/comments/:commentId/replies', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), reply = text((req.body ?? {}).body, 'body', 4000).trim();
  const comment = studioFor(doc.id).comments.find(c => c.id === req.params.commentId);
  if (!comment) throw new AppError(404, 'Comment not found');
  const session = await writer(req, res, doc.projectId, 'comment on documents');
  if (!session) return;
  const authorName = await nameOf(session.sub);
  comment.replies.push({ id: `r-${randomUUID().slice(0, 8)}`, body: reply, authorId: session.sub, authorName, createdAt: clock.nowIso() });
  if (comment.authorId !== session.sub) void notify([comment.authorId], { type: 'system', title: `${authorName} replied on ${doc.title}`, body: reply.slice(0, 200), action: { href: docHref(doc.id), label: 'Open the page' }, payload: { tenant: 'orgiq', kind: 'document-comment', documentId: doc.id } });
  res.status(201).json(view(doc.id));
}));

workDocumentStudioRouter.patch('/documents/:documentId/comments/:commentId', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), resolved = (req.body ?? {}).resolved;
  if (typeof resolved !== 'boolean') throw new ValidationError('resolved is true or false');
  const comment = studioFor(doc.id).comments.find(c => c.id === req.params.commentId);
  if (!comment) throw new AppError(404, 'Comment not found');
  const session = await writer(req, res, doc.projectId, 'resolve comments');
  if (!session) return;
  comment.resolved = resolved; comment.resolvedBy = resolved ? await nameOf(session.sub) : null;
  res.json(view(doc.id));
}));

workDocumentStudioRouter.post('/documents/:documentId/reviews', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), body = (req.body ?? {}) as Record<string, unknown>;
  const reviewerId = id(body.reviewerId), due = text(body.due, 'due', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new ValidationError('due is a date, YYYY-MM-DD');
  const note = text(body.note, 'note', 500, false).trim() || null;
  const reviewer = await getUser(reviewerId);
  if (!reviewer || !(reviewer.grants.orgiq?.length)) throw new ValidationError('The reviewer must be someone in Work');
  const session = await writer(req, res, doc.projectId, 'request reviews');
  if (!session) return;
  const state = studioFor(doc.id), requestedByName = await nameOf(session.sub);
  const open = state.reviews.find(r => r.reviewerId === reviewerId && r.state === 'requested');
  if (open) { open.due = due; open.note = note ?? open.note; }
  else state.reviews.push({ id: `rv-${randomUUID().slice(0, 8)}`, reviewerId, reviewerName: reviewer.displayName, requestedBy: session.sub, requestedByName, due, state: 'requested', note, createdAt: clock.nowIso(), decidedAt: null });
  state.stage = 'in-review';
  void notify([reviewerId], { type: 'system', title: `${requestedByName} asked you to review ${doc.title}`, body: `Due ${due}.${note ? ` ${note}` : ''}`, action: { href: docHref(doc.id), label: 'Review' }, payload: { tenant: 'orgiq', kind: 'document-review', documentId: doc.id } });
  res.status(201).json(view(doc.id));
}));

workDocumentStudioRouter.patch('/documents/:documentId/reviews/:reviewId', asyncHandler(async (req, res) => {
  const session = await reader(req.session);
  const doc = await page(req.params.documentId as string), body = (req.body ?? {}) as Record<string, unknown>;
  const state = studioFor(doc.id), review = state.reviews.find(r => r.id === req.params.reviewId);
  if (!review) throw new AppError(404, 'Review not found');
  if (review.reviewerId !== session.sub) throw new AppError(403, `This review is ${review.reviewerName}'s to answer`);
  if (body.state !== 'approved' && body.state !== 'changes-requested') throw new ValidationError('state is approved or changes-requested');
  review.state = body.state; review.note = text(body.note, 'note', 500, false).trim() || review.note; review.decidedAt = clock.nowIso();
  if (state.reviews.every(r => r.state === 'approved')) state.stage = 'approved';
  else if (review.state === 'changes-requested') state.stage = 'draft';
  void notify([review.requestedBy], { type: 'system', title: `${review.reviewerName} ${review.state === 'approved' ? 'approved' : 'asked for changes to'} ${doc.title}`, body: review.note ?? '', action: { href: docHref(doc.id), label: 'Open the page' }, payload: { tenant: 'orgiq', kind: 'document-review', documentId: doc.id } });
  res.json(view(doc.id));
}));

workDocumentStudioRouter.patch('/documents/:documentId/stage', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), stage = (req.body ?? {}).stage as DocumentStage;
  if (!['draft', 'in-review', 'approved'].includes(stage)) throw new ValidationError('stage is draft, in-review or approved');
  if (!await writer(req, res, doc.projectId, 'edit documents')) return;
  studioFor(doc.id).stage = stage;
  res.json(view(doc.id));
}));

workDocumentStudioRouter.post('/documents/:documentId/versions', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string), label = text((req.body ?? {}).label, 'label', 120, false).trim() || 'Saved version';
  const session = await writer(req, res, doc.projectId, 'edit documents');
  if (!session) return;
  addVersion(doc.id, { label, title: doc.title, markdown: doc.markdown, authorName: await nameOf(session.sub) });
  res.status(201).json(view(doc.id));
}));

workDocumentStudioRouter.post('/documents/:documentId/versions/:versionId/restore', asyncHandler(async (req, res) => {
  const doc = await page(req.params.documentId as string);
  const version = studioFor(doc.id).versions.find(v => v.id === req.params.versionId);
  if (!version) throw new AppError(404, 'Version not found');
  const session = await writer(req, res, doc.projectId, 'edit documents');
  if (!session) return;
  const authorName = await nameOf(session.sub);
  addVersion(doc.id, { label: 'Before restore', title: doc.title, markdown: doc.markdown, authorName });
  const updated = await updateWorkspaceDocument(doc.id, { markdown: version.markdown, title: version.title });
  addVersion(doc.id, { label: `Restored "${version.label}"`, title: version.title, markdown: version.markdown, authorName });
  void notifyWorkGraphChanged(doc.projectId, 'work-document');
  res.json({ document: updated, studio: view(doc.id) });
}));

workDocumentStudioRouter.get('/documents/:documentId/export.md', asyncHandler(async (req, res) => {
  await reader(req.session);
  const doc = await page(req.params.documentId as string);
  const file = doc.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'page';
  res.set('Content-Type', 'text/markdown; charset=utf-8').set('Content-Disposition', `attachment; filename="${file}.md"`).send(doc.markdown.startsWith('# ') ? doc.markdown : `# ${doc.title}\n\n${doc.markdown}`);
}));

workDocumentStudioRouter.get('/document-reviews/mine', asyncHandler(async (req, res) => {
  const session = await reader(req.session);
  const mine = studioStates.rows().flatMap(s => s.reviews.filter(r => r.reviewerId === session.sub && r.state === 'requested').map(r => ({ ...r, documentId: s.documentId })));
  const rows = (await Promise.all(mine.map(async r => {
    const doc = await getWorkspaceDocument(r.documentId);
    if (!doc) return null;
    const project = await getProject(doc.projectId);
    return { reviewId: r.id, documentId: doc.id, title: doc.title, projectId: doc.projectId, projectName: project?.name ?? null, requestedByName: r.requestedByName, due: r.due, note: r.note, href: docHref(doc.id),
      overdue: r.due < clock.nowIso().slice(0, 10) };
  }))).filter(Boolean);
  res.set('Cache-Control', 'no-store').json({ reviews: rows.sort((a, b) => a!.due.localeCompare(b!.due)) });
}));

workDocumentStudioRouter.get('/workspace-documents/search', asyncHandler(async (req, res) => {
  await reader(req.session);
  const q = text(req.query.q, 'q', 200).trim().toLowerCase();
  const terms = q.split(/\s+/).filter(t => t.length > 1);
  const { workspaceDocuments } = await import('../providers/work-documents.js');
  const projectNames = new Map<string, string | null>();
  const hits = [];
  for (const doc of workspaceDocuments.rows()) {
    if (doc.kind !== 'page') continue;
    const hay = `${doc.title}\n${doc.markdown}`.toLowerCase();
    if (!terms.every(t => hay.includes(t))) continue;
    const plain = doc.markdown.replace(/^# .*\n+/, ''), at = Math.max(0, plain.toLowerCase().indexOf(terms[0] ?? ''));
    const snippet = plain.slice(Math.max(0, at - 60), at + 140).replace(/[#*>|[\]]/g, '').replace(/\(\/iq[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    if (!projectNames.has(doc.projectId)) projectNames.set(doc.projectId, (await getProject(doc.projectId))?.name ?? null);
    hits.push({ documentId: doc.id, title: doc.title, projectId: doc.projectId, projectName: projectNames.get(doc.projectId), snippet, stage: stageLabel(studioFor(doc.id).stage), href: docHref(doc.id), updatedAt: doc.updatedAt });
  }
  res.set('Cache-Control', 'no-store').json({ q, documents: hits.slice(0, 50) });
}));
