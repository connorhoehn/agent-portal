// /api/assessment — the reviewer's desk, trends, the living rubric and flag
// rules. Mounted inside assessmentRouter (tenant gate already applied).
//   reads                                   -> ViewAssessment
//   confirm / overrule a score, draft feedback -> ScoreAssessment
//   send feedback to a team                 -> PublishReport
//   rubric and flag-rule proposals (read-only previews) -> ViewAssessment
//   apply a rubric change or a flag rule    -> ManageAssessmentConfig
import { Router } from 'express';
import { asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { requireAction } from '../lib/authz.js';
import { isValidTeamId } from '../providers/assessment.js';
import * as R from '../providers/assessment-review.js';

export const assessmentReviewRouter: Router = Router();

const viewGate = requireAction('ViewAssessment');
const scoreGate = requireAction('ScoreAssessment');
const publishGate = requireAction('PublishReport');
const configGate = requireAction('ManageAssessmentConfig');

const actorOf = (req: { session?: { name?: string; sub?: string } }) => ({
  name: req.session?.name?.trim() || req.session?.sub || 'A reviewer', sub: req.session?.sub ?? null,
});
const text = (v: unknown, field: string, max = 4000): string => {
  if (typeof v !== 'string' || !v.trim()) throw new ValidationError(`${field} is required`);
  if (v.length > max) throw new ValidationError(`${field} is longer than ${max} characters`);
  return v.trim();
};
const teamParam = (raw: unknown): string => {
  const id = typeof raw === 'string' ? raw : '';
  if (!id || !isValidTeamId(id)) throw new ValidationError('not a team');
  return id;
};

assessmentReviewRouter.get('/review/queue', viewGate, asyncHandler(async (_req, res) => {
  res.json(await R.reviewQueue());
}));

assessmentReviewRouter.get('/review/summary', viewGate, asyncHandler(async (_req, res) => {
  res.json(await R.cycleSummary());
}));

assessmentReviewRouter.get('/review/disagreements', viewGate, asyncHandler(async (_req, res) => {
  res.json(await R.disagreements());
}));

assessmentReviewRouter.get('/review/items/:itemId', viewGate, asyncHandler(async (req, res) => {
  const item = await R.reviewItem(String(req.params['itemId']));
  if (!item) throw new NotFoundError('There is no such score to review.');
  res.json(item);
}));

assessmentReviewRouter.post('/review/items/:itemId/confirm', scoreGate, asyncHandler(async (req, res) => {
  const out = await R.decide(String(req.params['itemId']), { kind: 'confirm' }, actorOf(req));
  if (!out) throw new NotFoundError('There is no such score to review.');
  res.json(out);
}));

assessmentReviewRouter.post('/review/items/:itemId/overrule', scoreGate, asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { level?: unknown; reason?: unknown };
  const level = body.level === null ? null : Number(body.level);
  if (level !== null && (!Number.isInteger(level) || level < 0 || level > 5)) throw new ValidationError('level must be 0 to 5');
  const reason = text(body.reason, 'reason', 600);
  const out = await R.decide(String(req.params['itemId']), { kind: 'overrule', level, reason }, actorOf(req));
  if (!out) throw new NotFoundError('There is no such score to review.');
  if ('error' in out) throw new ValidationError(out.error ?? 'The overrule was refused.');
  res.json(out);
}));

assessmentReviewRouter.get('/review/teams/:teamId/feedback', viewGate, asyncHandler(async (req, res) => {
  res.json({ sent: R.sentFeedbackFor(teamParam(req.params['teamId'])) });
}));

assessmentReviewRouter.post('/review/teams/:teamId/feedback/draft', scoreGate, asyncHandler(async (req, res) => {
  const draft = await R.draftFeedback(teamParam(req.params['teamId']), actorOf(req).name);
  if (!draft) throw new NotFoundError('team not found');
  res.json(draft);
}));

assessmentReviewRouter.post('/review/teams/:teamId/feedback/send', publishGate, asyncHandler(async (req, res) => {
  const teamId = teamParam(req.params['teamId']);
  const body = (req.body ?? {}) as { subject?: unknown; body?: unknown; remediation?: unknown };
  const remediation = Array.isArray(body.remediation)
    ? body.remediation.filter((r): r is { dimension_id: string; title: string; detail: string } =>
      !!r && typeof r === 'object' && typeof (r as { title?: unknown }).title === 'string').slice(0, 10)
    : [];
  res.status(201).json(R.sendFeedback(teamId, { subject: text(body.subject, 'subject', 200), body: text(body.body, 'body', 8000), remediation }, actorOf(req).name));
}));

assessmentReviewRouter.get('/flag-rules', viewGate, asyncHandler(async (_req, res) => {
  res.json({ rules: R.listRules() });
}));

assessmentReviewRouter.post('/flag-rules/proposal', viewGate, asyncHandler(async (req, res) => {
  const proposal = await R.proposeRule(text((req.body as { instruction?: unknown })?.instruction, 'instruction', 300));
  if (!proposal) throw new ValidationError('Say the rule as "Flag any …": for example "flag any team with no integration tests", "flag any claim 2 levels above the evidence", "flag any score at level 3 or above on the team\'s own account".');
  res.json(proposal);
}));

assessmentReviewRouter.post('/flag-rules', configGate, asyncHandler(async (req, res) => {
  const proposal = await R.proposeRule(text((req.body as { instruction?: unknown })?.instruction, 'instruction', 300));
  if (!proposal) throw new ValidationError('That is not a rule the desk can run.');
  res.status(201).json({ rule: R.addRule(proposal.rule, actorOf(req).name), fires: proposal.fires.length });
}));

for (const state of ['pause', 'resume'] as const) {
  assessmentReviewRouter.post(`/flag-rules/:ruleId/${state}`, configGate, asyncHandler(async (req, res) => {
    const row = R.setRuleActive(String(req.params['ruleId']), state === 'resume');
    if (!row) throw new NotFoundError('There is no such rule.');
    res.json({ rule: row });
  }));
}

assessmentReviewRouter.get('/rubric/versions', viewGate, asyncHandler(async (_req, res) => {
  res.json({ versions: R.rubricVersions() });
}));

assessmentReviewRouter.post('/rubric/proposal', viewGate, asyncHandler(async (req, res) => {
  const out = await R.proposeRubricChange(text((req.body as { instruction?: unknown })?.instruction, 'instruction', 400));
  if ('error' in out) throw new ValidationError(out.error);
  res.json(out);
}));

assessmentReviewRouter.post('/rubric/versions', configGate, asyncHandler(async (req, res) => {
  const out = await R.proposeRubricChange(text((req.body as { instruction?: unknown })?.instruction, 'instruction', 400));
  if ('error' in out) throw new ValidationError(out.error);
  res.status(201).json({ version: R.applyRubricChange(out, actorOf(req).name) });
}));

assessmentReviewRouter.get('/trends', viewGate, asyncHandler(async (_req, res) => {
  res.json(await R.trends());
}));

assessmentReviewRouter.get('/trends/teams/:teamId/plan', viewGate, asyncHandler(async (req, res) => {
  const plan = await R.teamPlan(teamParam(req.params['teamId']));
  if (!plan) throw new NotFoundError('team not found');
  res.json(plan);
}));

assessmentReviewRouter.post('/trends/ask', viewGate, asyncHandler(async (req, res) => {
  res.json(await R.ask(text((req.body as { question?: unknown })?.question, 'question', 300)));
}));
