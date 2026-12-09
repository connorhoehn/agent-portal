// The studio's pieces around a Work page (DocumentRecordPage WorkspacePage):
// the agent bar (ask about the selection), the suggestion drawn in the text,
// and the docked side pane with Outline, Comments, Review, History and Sources.
import { useState, type DragEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button, ChangeDiff, DockedAside, FollowUpChips, Inline, InlineAlert, Input, MetaLine, Select, Stack, StatusPill, SuggestionCard as OfferCard, T, Tabs } from '@connorhoehn/ui-components/shared';
import { SuggestionCard } from '@connorhoehn/ui-components/doc-editor';
import { relativeTime } from '../../../lib/relativeTime';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import {
  addComment, answerReview, decisionIn, diffPairs, moveSection, recordDecision, replyToComment, requestReview, resolveComment, restoreVersion, saveVersion, sections, setStage, stageTone,
  type Studio, type Suggestion,
} from './studioApi';

const ASKS = ['Tighten', 'Make this a table', 'Add the numbers from the last run report', "What's missing?", 'Continue from here', 'Summarize the open comments'];

/** Under the title: what is selected, the quick asks, and a short instruction. */
export function AgentBar({ selection, busy, onAsk, onComment, disabled }: { selection: string; busy: boolean; disabled: boolean; onAsk(instruction: string): void; onComment(): void }) {
  const [instruction, setInstruction] = useState('');
  const send = () => { const text = instruction.trim(); if (text) { onAsk(text); setInstruction(''); } };
  return <Stack gap="xs" data-testid="studio-agent-bar">
    <Inline gap="sm" align="center" wrap={false}>
      <Input size="sm" className="min-w-0 flex-1" value={instruction} onChange={event => setInstruction(event.target.value)} disabled={disabled || busy}
        onKeyDown={event => { if (event.key === 'Enter') send(); }} aria-label="Ask the agent about this page"
        placeholder={selection ? 'Ask about the selection: "tighten", "make this a table", "what\'s missing?"' : 'Ask the agent: "continue from here", "add the numbers", "what\'s missing?"'} data-testid="studio-agent-input" />
      <Button size="sm" variant="primary" onClick={send} disabled={disabled || busy || !instruction.trim()} data-testid="studio-agent-send">{busy ? 'Writing…' : 'Ask'}</Button>
      {selection && <Button size="sm" variant="secondary" onClick={onComment} data-testid="studio-comment-selection">Comment</Button>}
    </Inline>
    {selection && <T size="xs" tone="secondary" className="line-clamp-1" data-testid="studio-selection">Selected: “{selection.slice(0, 140)}{selection.length > 140 ? '…' : ''}”</T>}
    {!disabled && <FollowUpChips suggestions={selection ? ASKS : ASKS.slice(2)} onSelect={onAsk} label="Ask the agent" />}
  </Stack>;
}

/** The agent's suggestion, drawn in the text where it would land. */
export function InlineSuggestion({ suggestion, onAccept, onReject }: { suggestion: Suggestion; onAccept(): void; onReject(): void }) {
  return <Stack gap="xs" data-testid="studio-suggestion">
    <SuggestionCard kind={suggestion.mode === 'replace' ? 'replace' : 'insert'} author="Agent" context={`${suggestion.label}. ${suggestion.note}`}
      deletedText={suggestion.mode === 'replace' ? suggestion.before : undefined} insertedBlocks={suggestion.after.split(/\n{2,}/)}
      onAccept={onAccept} onReject={onReject} acceptLabel="Accept" active />
    {suggestion.sources.length > 0 && <MetaLine size="xs" tone="secondary" items={['From', ...suggestion.sources.map(s => s.label)]} />}
  </Stack>;
}

type Tab = 'outline' | 'comments' | 'review' | 'history' | 'sources';
export function StudioPane(props: {
  documentId: string; markdown: string; studio: Studio; mayEdit: boolean; pendingQuote: string | null; tab: Tab; onTab(tab: Tab): void;
  onStudio(next: Studio): void; onMarkdown(next: string): void; onRestored(): void; onClearQuote(): void;
}) {
  const { studio, tab } = props;
  const open = studio.comments.filter(c => !c.resolved).length, waiting = studio.reviews.filter(r => r.state === 'requested').length;
  return <DockedAside width={360} title="Page" data-testid="studio-pane">
    <Stack gap="md">
      <Tabs size="sm" value={tab} onValueChange={id => props.onTab(id as Tab)} aria-label="Page tools" items={[
        { id: 'outline', label: 'Outline' }, { id: 'comments', label: 'Comments', badge: open || undefined },
        { id: 'review', label: 'Review', badge: waiting || undefined }, { id: 'history', label: 'History' }, { id: 'sources', label: 'Sources', badge: studio.sources.length || undefined }]} />
      {tab === 'outline' && <Outline {...props} />}
      {tab === 'comments' && <Comments {...props} />}
      {tab === 'review' && <Review {...props} />}
      {tab === 'history' && <History {...props} />}
      {tab === 'sources' && <Sources {...props} />}
    </Stack>
  </DockedAside>;
}

/** The sections, reordered by dragging one onto another (or with the arrows). */
function Outline({ markdown, mayEdit, onMarkdown }: Parameters<typeof StudioPane>[0]) {
  const top = sections(markdown).filter(s => s.level === 2);
  const [dragging, setDragging] = useState<string | null>(null);
  if (!top.length) return <T size="sm" tone="secondary" wrap>No sections yet. Headings that start with ## become the outline.</T>;
  const drop = (event: DragEvent, beforeId: string | null) => { event.preventDefault(); if (dragging) onMarkdown(moveSection(markdown, dragging, beforeId)); setDragging(null); };
  return <Stack gap="xs" data-testid="studio-outline">
    {mayEdit && <T size="xs" tone="secondary">Drag a section to move it.</T>}
    {top.map((s, i) => <Inline key={s.id} gap="xs" align="center" wrap={false} draggable={mayEdit} onDragStart={() => setDragging(s.id)} onDragOver={event => event.preventDefault()} onDrop={event => drop(event, s.id)}
      className={`rounded-md border border-border px-2 py-1 ${dragging === s.id ? 'opacity-50' : ''} ${mayEdit ? 'cursor-grab' : ''}`} data-testid="studio-outline-section">
      <T size="sm" className="min-w-0 flex-1 truncate">{s.heading}</T>
      {mayEdit && <>
        <Button size="sm" variant="ghost" disabled={i === 0} aria-label={`Move ${s.heading} up`} onClick={() => onMarkdown(moveSection(markdown, s.id, top[i - 1]!.id))}>↑</Button>
        <Button size="sm" variant="ghost" disabled={i === top.length - 1} aria-label={`Move ${s.heading} down`} onClick={() => onMarkdown(moveSection(markdown, s.id, top[i + 2]?.id ?? null))}>↓</Button>
      </>}
    </Inline>)}
    {mayEdit && dragging && <Inline className="rounded-md border border-dashed border-border px-2 py-1" onDragOver={event => event.preventDefault()} onDrop={event => drop(event, null)}><T size="xs" tone="secondary">Drop here to move it to the end</T></Inline>}
  </Stack>;
}

function Comments({ documentId, studio, mayEdit, pendingQuote, onStudio, onClearQuote }: Parameters<typeof StudioPane>[0]) {
  const [body, setBody] = useState(''), [replies, setReplies] = useState<Record<string, string>>({}), [showResolved, setShowResolved] = useState(false);
  const run = async (work: () => Promise<Studio>) => { try { onStudio(await work()); } catch (cause) { toastError(null, 'Could not save the comment', cause instanceof Error ? cause.message : 'Try again.'); } };
  const shown = studio.comments.filter(c => showResolved || !c.resolved);
  const resolvedCount = studio.comments.length - studio.comments.filter(c => !c.resolved).length;
  return <Stack gap="md" data-testid="studio-comments">
    {pendingQuote !== null && mayEdit && <Stack gap="xs">
      <T size="xs" tone="secondary" className="line-clamp-2">On “{pendingQuote}”</T>
      <Input size="sm" autoFocus value={body} onChange={event => setBody(event.target.value)} placeholder="Add a comment" aria-label="Comment on the selection"
        onKeyDown={event => { if (event.key === 'Enter' && body.trim()) { void run(() => addComment(documentId, pendingQuote, body.trim())); setBody(''); onClearQuote(); } }} data-testid="studio-comment-input" />
      <Inline gap="xs"><Button size="sm" variant="primary" disabled={!body.trim()} onClick={() => { void run(() => addComment(documentId, pendingQuote, body.trim())); setBody(''); onClearQuote(); }}>Comment</Button>
        <Button size="sm" variant="ghost" onClick={onClearQuote}>Cancel</Button></Inline>
    </Stack>}
    {!shown.length && <T size="sm" tone="secondary" wrap>No open comments. Select text in the page and choose Comment.</T>}
    {shown.map(c => <Stack key={c.id} gap="xs" className="rounded-md border border-border p-2" data-testid="studio-comment">
      {c.quote && <T size="xs" tone="secondary" className="line-clamp-2 border-l-2 border-border pl-2">{c.quote}</T>}
      <MetaLine size="xs" tone="secondary" items={[c.authorName, relativeTime(c.createdAt), c.resolved ? `Resolved by ${c.resolvedBy ?? 'someone'}` : null]} />
      <T size="sm" wrap>{c.body}</T>
      {c.replies.map(r => <Stack key={r.id} gap="none" className="pl-3"><MetaLine size="xs" tone="secondary" items={[r.authorName, relativeTime(r.createdAt)]} /><T size="sm" wrap>{r.body}</T></Stack>)}
      {mayEdit && !c.resolved && <Inline gap="xs" wrap={false}>
        <Input size="sm" className="min-w-0 flex-1" value={replies[c.id] ?? ''} onChange={event => setReplies(v => ({ ...v, [c.id]: event.target.value }))} placeholder="Reply" aria-label={`Reply to ${c.authorName}`}
          onKeyDown={event => { const text = (replies[c.id] ?? '').trim(); if (event.key === 'Enter' && text) { void run(() => replyToComment(documentId, c.id, text)); setReplies(v => ({ ...v, [c.id]: '' })); } }} />
        <Button size="sm" variant="ghost" onClick={() => void run(() => resolveComment(documentId, c.id, true))} data-testid="studio-comment-resolve">Resolve</Button>
      </Inline>}
      {mayEdit && c.resolved && <Inline><Button size="sm" variant="ghost" onClick={() => void run(() => resolveComment(documentId, c.id, false))}>Reopen</Button></Inline>}
    </Stack>)}
    {resolvedCount > 0 && <Inline><Button size="sm" variant="ghost" onClick={() => setShowResolved(v => !v)}>{showResolved ? 'Hide resolved' : `Show ${resolvedCount} resolved`}</Button></Inline>}
  </Stack>;
}

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
function Review({ documentId, studio, mayEdit, markdown, onStudio }: Parameters<typeof StudioPane>[0]) {
  const navigate = useNavigate();
  const [reviewer, setReviewer] = useState(''), [due, setDue] = useState(inDays(3)), [note, setNote] = useState(''), [answer, setAnswer] = useState('');
  const [recorded, setRecorded] = useState<string | null>(null);
  const run = async (work: () => Promise<Studio>, done?: string) => { try { onStudio(await work()); if (done) toastSuccess(null, done); } catch (cause) { toastError(null, 'Could not update the review', cause instanceof Error ? cause.message : 'Try again.'); } };
  const mine = studio.reviews.find(r => r.reviewerId === studio.me && r.state === 'requested');
  const decision = decisionIn(markdown);
  return <Stack gap="md" data-testid="studio-review">
    <Inline gap="sm" align="center"><StatusPill tone={stageTone(studio.stage)} label={studio.stageLabel} />
      {mayEdit && studio.stage !== 'approved' && studio.stage !== 'in-review' && <T size="xs" tone="secondary">Ask someone to review it to move it on.</T>}</Inline>
    {mine && <Stack gap="xs" className="rounded-md border border-border p-2" data-testid="studio-my-review">
      <T size="sm" weight="semibold">{mine.requestedByName} asked for your review by {mine.due}</T>
      {mine.note && <T size="sm" tone="secondary" wrap>{mine.note}</T>}
      <Input size="sm" value={answer} onChange={event => setAnswer(event.target.value)} placeholder="A note with your answer (optional)" aria-label="Review note" />
      <Inline gap="xs"><Button size="sm" variant="primary" onClick={() => void run(() => answerReview(documentId, mine.id, 'approved', answer), 'Approved')} data-testid="studio-approve">Approve</Button>
        <Button size="sm" variant="secondary" onClick={() => void run(() => answerReview(documentId, mine.id, 'changes-requested', answer), 'Changes requested')}>Ask for changes</Button></Inline>
    </Stack>}
    {studio.reviews.length > 0 && <Stack gap="xs">{studio.reviews.map(r => <Inline key={r.id} gap="sm" align="center" wrap={false} data-testid="studio-review-row">
      <T size="sm" className="min-w-0 flex-1 truncate">{r.reviewerName}</T>
      <StatusPill size="sm" tone={r.state === 'approved' ? 'success' : r.state === 'changes-requested' ? 'warning' : 'pending'} label={r.state === 'approved' ? 'Approved' : r.state === 'changes-requested' ? 'Changes asked' : `Due ${r.due}`} />
    </Inline>)}</Stack>}
    {mayEdit && <Stack gap="xs" data-testid="studio-request-review">
      <T size="sm" weight="semibold">Ask for a review</T>
      <Select size="sm" value={reviewer} onChange={event => setReviewer(event.target.value)} aria-label="Reviewer" placeholder="Choose a reviewer" searchable
        options={studio.reviewers.map(p => ({ value: p.id, label: p.onInitiative ? `${p.name} (on this initiative)` : p.name }))} data-testid="studio-reviewer" />
      <Inline gap="xs" wrap={false}><T size="xs" tone="secondary">Due</T><Input size="sm" type="date" value={due} onChange={event => setDue(event.target.value)} aria-label="Due date" /></Inline>
      <Input size="sm" value={note} onChange={event => setNote(event.target.value)} placeholder="What should they look at? (optional)" aria-label="Note to the reviewer" />
      <Inline><Button size="sm" variant="primary" disabled={!reviewer || !due} onClick={() => { void run(() => requestReview(documentId, reviewer, due, note), 'Review requested'); setReviewer(''); setNote(''); }} data-testid="studio-request-send">Request review</Button>
        {studio.stage !== 'draft' && <Button size="sm" variant="ghost" onClick={() => void run(() => setStage(documentId, 'draft'))}>Back to draft</Button>}</Inline>
    </Stack>}
    {decision && mayEdit && (recorded
      ? <InlineAlert tone="success">Recorded in Work as a waiting decision. <Button size="sm" variant="ghost" onClick={() => navigate(`/iq/decisions/${encodeURIComponent(recorded)}`)}>Open it</Button></InlineAlert>
      : <OfferCard title="Record this decision in Work" reason={decision.statement} actionLabel="Record" context="From the page's Decision or Recommendation section; the initiative's owner decides it."
        onSelect={() => { void recordDecision(studio.projectId, decision.statement, decision.context).then(d => setRecorded(d.id), (cause: unknown) => toastError(null, 'Could not record the decision', cause instanceof Error ? cause.message : 'Try again.')); }} data-testid="studio-record-decision" />)}
  </Stack>;
}

function History({ documentId, studio, markdown, mayEdit, onStudio, onRestored }: Parameters<typeof StudioPane>[0]) {
  const [picked, setPicked] = useState<string | null>(null), [label, setLabel] = useState('');
  const version = studio.versions.find(v => v.id === picked);
  return <Stack gap="md" data-testid="studio-history">
    {mayEdit && <Inline gap="xs" wrap={false}><Input size="sm" className="min-w-0 flex-1" value={label} onChange={event => setLabel(event.target.value)} placeholder="Name this version" aria-label="Version name" />
      <Button size="sm" variant="secondary" onClick={() => { void saveVersion(documentId, label.trim()).then(onStudio, () => toastError(null, 'Could not save the version')); setLabel(''); }}>Save version</Button></Inline>}
    {studio.versions.map(v => <Button key={v.id} variant={picked === v.id ? 'secondary' : 'ghost'} size="sm" className="!h-auto !justify-start !py-2 text-left" onClick={() => setPicked(picked === v.id ? null : v.id)} data-testid="studio-version">
      <Stack gap="none" className="min-w-0 text-left"><T size="sm" weight="semibold" className="truncate">{v.label}</T><MetaLine size="xs" tone="secondary" items={[v.authorName, relativeTime(v.createdAt)]} /></Stack>
    </Button>)}
    {version && <Stack gap="xs" data-testid="studio-compare">
      <T size="sm" weight="semibold">“{version.label}” compared with now</T>
      {diffPairs(version.markdown, markdown).length ? <ChangeDiff pairs={diffPairs(version.markdown, markdown)} beforeLabel={version.label} afterLabel="Now" /> : <T size="sm" tone="secondary">The same as now.</T>}
      {mayEdit && <Inline><Button size="sm" variant="secondary" onClick={() => { void restoreVersion(documentId, version.id).then(r => { onStudio({ ...studio, ...r.studio }); setPicked(null); onRestored(); toastSuccess(null, `Restored “${version.label}”`, 'The text before it is kept as a version.'); }, () => toastError(null, 'Could not restore the version')); }} data-testid="studio-restore">Restore this version</Button></Inline>}
    </Stack>}
  </Stack>;
}

function Sources({ studio }: Parameters<typeof StudioPane>[0]) {
  const navigate = useNavigate();
  if (!studio.sources.length) return <T size="sm" tone="secondary" wrap>No sources recorded. Pages the agent drafts list the records they came from here.</T>;
  return <Stack gap="xs" data-testid="studio-sources">
    {studio.instruction && <T size="xs" tone="secondary" wrap>Drafted from: “{studio.instruction}”</T>}
    {studio.sources.map(s => <Button key={`${s.kind}:${s.id}`} size="sm" variant="ghost" className="!h-auto !justify-start !py-1 text-left" onClick={() => navigate(s.href)}>
      <Stack gap="none" className="min-w-0 text-left"><T size="sm" className="truncate">{s.label}</T><T size="xs" tone="secondary">{s.kind.replace('-', ' ')}</T></Stack>
    </Button>)}
  </Stack>;
}
