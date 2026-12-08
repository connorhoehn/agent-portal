// AT-2 (audit AS-2, AS-3): an assessment closes. Publishing stores the
// team's result with who and when, and is refused while the result is still
// moving; a lead's sign-off locks the round; the next round is a lead's
// explicit act with a reason, and the previous round stays readable.
//
// Same harness as assessment-team-lifecycle.test.ts.

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true }, auth: {} } }));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
    ] },
    { id: 'lead-assessor', tenant: 'assessment', label: 'Lead Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageTeamLifecycle', 'ManageKnowledge', 'ViewObservability',
    ] },
    { id: 'program-lead', tenant: 'assessment', label: 'Program Lead', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageTeamLifecycle', 'ManageKnowledge', 'ViewObservability',
      'ManageAssessmentConfig', 'ManageUsers',
    ] },
  ],
}));

import express from 'express';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Session } from '../../lib/session.js';
import * as M from '../../mock/assessment.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { setNotificationSink } from '../../lib/social-notify.js';

const ASSESSOR: Partial<Session> = { role: 'assessor', sub: 'u-asha', name: 'Asha Nair' };
const LEAD: Partial<Session> = { role: 'lead-assessor', sub: 'u-jonas', name: 'Jonas Lindqvist' };
const PROGRAM_LEAD: Partial<Session> = { role: 'program-lead', sub: 'u-farah', name: 'Farah Osei' };

function buildApp(session: Partial<Session>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { tenant: 'assessment', grants: {}, iat: 0, ...session } as Session;
    next();
  });
  app.use('/api/assessment', assessmentRouter);
  app.use(errorHandler);
  return app;
}

beforeEach(() => fixtureRegistry.resetAll());

const PUB = (team: string) => `/api/assessment/teams/${team}/publications`;

describe('publishing refuses a result that is still moving', () => {
  it('refuses while an N/A request is pending, naming it, and stores nothing', async () => {
    const res = await request(buildApp(LEAD)).post(PUB('TEAM-001')).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/N\/A request on dimension 7 .*waiting for a lead's decision/);
    expect(M.publications()).toHaveLength(0);
  });

  it('refuses while a run on the team is in flight, naming the command', async () => {
    const seed = M.runs()[0]!;
    M.runsFixture.rows().push({ ...seed, id: 'RUN-AT2', team_id: 'TEAM-002', status: 'running', command: 'score-dimensions' });
    const res = await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/run in flight \(score-dimensions\)/);
  });

  it('refuses an assessor (no PublishReport)', async () => {
    expect((await request(buildApp(ASSESSOR)).post(PUB('TEAM-002')).send({})).status).toBe(403);
  });
});

describe('a publication is stored with its snapshot and never changes', () => {
  it('stores who, when, the note and every dimension, lists it, and keeps it after scoring moves', async () => {
    const app = buildApp(LEAD);
    const res = await request(app).post(PUB('TEAM-002')).send({ note: 'Quarter close' });
    expect(res.status).toBe(201);
    const pub = res.body.publication;
    expect(pub).toMatchObject({ team_id: 'TEAM-002', round_number: 1, kind: 'report', published_by: 'u-jonas', published_by_name: 'Jonas Lindqvist', note: 'Quarter close' });
    expect(pub.dimensions).toHaveLength(M.DIMENSION_IDS.length);
    const before = pub.dimensions.find((d: { dimension_id: string }) => d.dimension_id === '1');

    const list = await request(app).get(PUB('TEAM-002'));
    expect(list.body.publications.map((p: { id: string }) => p.id)).toEqual([pub.id]);
    expect(list.body.round).toMatchObject({ number: 1, signed_off_at: null });

    // Scoring moves afterwards: the stored publication does not.
    M.scoresFor('TEAM-002')!['1']!.current_level = before.level === 4 ? 1 : 4;
    const again = await request(app).get(`/api/assessment/teams/TEAM-002/publications/${pub.id}`);
    expect(again.status).toBe(200);
    expect(again.body.dimensions.find((d: { dimension_id: string }) => d.dimension_id === '1')).toEqual(before);
    // An assessor reads it too; a role without ViewAssessment does not; another team's id is not this team's.
    expect((await request(buildApp(ASSESSOR)).get(`/api/assessment/teams/TEAM-002/publications/${pub.id}`)).status).toBe(200);
    expect((await request(buildApp({ role: 'member', sub: 'u-out' })).get(`/api/assessment/teams/TEAM-002/publications/${pub.id}`)).status).toBe(403);
    expect((await request(app).get(`/api/assessment/teams/TEAM-001/publications/${pub.id}`)).status).toBe(404);
  });

  it('lets an assessor read the history', async () => {
    await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({});
    const res = await request(buildApp(ASSESSOR)).get(PUB('TEAM-002'));
    expect(res.status).toBe(200);
    expect(res.body.publications).toHaveLength(1);
  });
});

const signOff = async (team = 'TEAM-002') =>
  request(buildApp(LEAD)).post(PUB(team)).send({ sign_off: true, note: 'Round closed' });

describe('a lead signs a round off and it locks', () => {
  it('refuses an assessor a sign-off', async () => {
    expect((await request(buildApp(ASSESSOR)).post(PUB('TEAM-002')).send({ sign_off: true })).status).toBe(403);
    expect(M.findTeam('TEAM-002')!.current_round ?? null).toBeNull();
  });

  it('stores a sign-off publication and stamps the round', async () => {
    const res = await signOff();
    expect(res.status).toBe(201);
    expect(res.body.publication.kind).toBe('sign_off');
    expect(res.body.round).toMatchObject({ number: 1, signed_off_by: 'Jonas Lindqvist' });
    const detail = await request(buildApp(ASSESSOR)).get('/api/assessment/teams/TEAM-002');
    expect(detail.body.team.round.signed_off_by).toBe('Jonas Lindqvist');
  });

  it('refuses every write to the locked round with a sentence naming the round', async () => {
    await signOff();
    const asha = buildApp(ASSESSOR);
    const lead = buildApp(LEAD);
    const writes = [
      await request(asha).post('/api/assessment/teams/TEAM-002/evidence').send({ dimension_id: '1', excerpt: 'late evidence' }),
      await request(asha).post('/api/assessment/teams/TEAM-002/intake/text').send({ dimension_id: '1', text: 'a late note' }),
      await request(asha).post('/api/assessment/teams/TEAM-002/exceptions').send({ dimension_id: '3', reason: 'not relevant here' }),
      await request(asha).post('/api/assessment/teams/TEAM-002/scores/apply').send({ scores: [], relevant_dimension_ids: [] }),
      await request(lead).patch('/api/assessment/teams/TEAM-002/exceptions/3').send({ status: 'approved' }),
      await request(asha).post('/api/assessment/runs').send({ command: 'score-dimensions', team_id: 'TEAM-002' }),
    ];
    for (const w of writes) {
      expect(w.status).toBe(409);
      expect(w.body.error).toMatch(/^Round 1 of .+ was signed off by Jonas Lindqvist on .+ and is locked, so its scores, evidence and exceptions cannot change\./);
    }
    // Publishing again is refused too: the round is closed.
    expect((await request(lead).post(PUB('TEAM-002')).send({})).status).toBe(409);
  });
});

describe('the next round is a lead\'s explicit act with a reason', () => {
  const ROUNDS = (team: string) => `/api/assessment/teams/${team}/rounds`;

  it('refuses an assessor, and a lead without a reason', async () => {
    expect((await request(buildApp(ASSESSOR)).post(ROUNDS('TEAM-002')).send({ reason: 'again' })).status).toBe(403);
    const none = await request(buildApp(LEAD)).post(ROUNDS('TEAM-002')).send({});
    expect(none.status).toBe(400);
    expect(none.body.error).toMatch(/Say why a new round is starting/);
  });

  it('opens round 2 after a sign-off, unlocks writing, and keeps round 1 readable', async () => {
    const signed = (await signOff()).body.publication;
    const res = await request(buildApp(LEAD)).post(ROUNDS('TEAM-002')).send({ reason: 'Quarterly re-assessment' });
    expect(res.status).toBe(201);
    expect(res.body.round).toMatchObject({ number: 2, opened_by: 'Jonas Lindqvist', reason: 'Quarterly re-assessment', signed_off_at: null });
    expect(res.body.closed).toBeNull();
    expect(res.body.note).toMatch(/^Round 2 started by Jonas Lindqvist, .+: Quarterly re-assessment\./);
    expect(M.findTeam('TEAM-002')!.previous_result).not.toBeNull();
    const write = await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-002/evidence').send({ dimension_id: '1', excerpt: 'round 2 evidence' });
    expect(write.status).toBe(201);
    const old = await request(buildApp(ASSESSOR)).get(`${PUB('TEAM-002')}/${signed.id}`);
    expect(old.body).toEqual(signed);
  });

  it('keeps an unsigned round as a "round closed" publication before starting the next', async () => {
    const res = await request(buildApp(LEAD)).post(ROUNDS('TEAM-002')).send({ reason: 'Team re-organised' });
    expect(res.status).toBe(201);
    expect(res.body.closed).toMatchObject({ kind: 'round_closed', round_number: 1 });
    const list = await request(buildApp(LEAD)).get(PUB('TEAM-002'));
    expect(list.body.round.number).toBe(2);
    expect(list.body.publications.map((p: { kind: string }) => p.kind)).toEqual(['round_closed']);
  });
});

// AT-8: a new round counts only what was captured after it opened; an earlier
// entry that still holds is confirmed by a person and counts again, without
// being recorded again.
describe('confirming an earlier round\'s evidence carries it forward', () => {
  const ROUNDS = (team: string) => `/api/assessment/teams/${team}/rounds`;
  const CONFIRM = (team: string) => `/api/assessment/teams/${team}/rounds/current/confirmations`;
  const earliest = async (team: string) => {
    const ledger = await request(buildApp(ASSESSOR)).get(`/api/assessment/teams/${team}/provenance`);
    const items = ledger.body.items as Array<{ provenance_id: string; captured_at: string; evidence_count: number }>;
    return items.filter((i) => i.evidence_count > 0).sort((a, b) => a.captured_at.localeCompare(b.captured_at))[0]!;
  };

  it('refuses in round 1, where nothing came before', async () => {
    const entry = await earliest('TEAM-002');
    const res = await request(buildApp(ASSESSOR)).post(CONFIRM('TEAM-002')).send({ provenance_id: entry.provenance_id });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/first round/);
  });

  it('records who confirmed it on the round, once, and the round\'s result counts it', async () => {
    const entry = await earliest('TEAM-002');
    expect((await request(buildApp(LEAD)).post(ROUNDS('TEAM-002')).send({ reason: 'Quarterly re-assessment' })).status).toBe(201);
    const counted = async () => {
      const pub = await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({});
      return (pub.body.publication.dimensions as Array<{ evidence_counted: number }>).reduce((n, d) => n + d.evidence_counted, 0);
    };
    const before = await counted();
    const res = await request(buildApp(ASSESSOR)).post(CONFIRM('TEAM-002')).send({ provenance_id: entry.provenance_id });
    expect(res.status).toBe(201);
    expect(res.body.confirmation).toMatchObject({ provenance_id: entry.provenance_id, confirmed_by: 'Asha Nair' });
    expect(M.findTeam('TEAM-002')!.current_round!.confirmed).toHaveLength(1);
    const again = await request(buildApp(ASSESSOR)).post(CONFIRM('TEAM-002')).send({ provenance_id: entry.provenance_id });
    expect(again.status).toBe(201);
    expect(M.findTeam('TEAM-002')!.current_round!.confirmed).toHaveLength(1);
    expect(await counted()).toBe(before + entry.evidence_count);
  });

  it('refuses an entry the ledger does not hold, and a missing id', async () => {
    expect((await request(buildApp(LEAD)).post(ROUNDS('TEAM-002')).send({ reason: 'again' })).status).toBe(201);
    expect((await request(buildApp(ASSESSOR)).post(CONFIRM('TEAM-002')).send({ provenance_id: 'PROV-nope' })).status).toBe(404);
    expect((await request(buildApp(ASSESSOR)).post(CONFIRM('TEAM-002')).send({})).status).toBe(400);
  });
});

// AT-2 leftovers: every writer of a team's result passes the one lock check
// (provider.assertRoundsOpen), whichever route or run reaches it.
describe('every writer of a locked round is refused', () => {
  const LOCKED = /^Round 1 of .+ was signed off by Jonas Lindqvist on .+ and is locked/;
  const signedOff = async (team = 'TEAM-002') => { expect((await signOff(team)).status).toBe(201); };

  it('refuses committing submissions to a locked team and commits nothing', async () => {
    await signedOff();
    const env = M.submissionsFor('TEAM-002')[0];
    const res = await request(buildApp(ASSESSOR)).post('/api/assessment/submissions/commit')
      .send({ team_id: 'TEAM-002', envelope_ids: [env?.envelope_id ?? 'ENV-x'] });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ gate: 'round-locked' });
    expect(res.body.error).toMatch(LOCKED);
  });

  it('refuses a submissions clear that resets a locked team, and clears nothing', async () => {
    await signedOff();
    const before = M.submissionsFor('TEAM-002').length;
    const env = M.submissionsFor('TEAM-002')[0];
    const res = await request(buildApp(LEAD)).post('/api/assessment/submissions/clear')
      .send({ targets: [{ team_id: 'TEAM-002', envelope_id: env?.envelope_id ?? 'ENV-x' }], reset: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(LOCKED);
    expect(M.submissionsFor('TEAM-002')).toHaveLength(before);
    expect(M.findTeam('TEAM-002')!.current_round?.signed_off_by).toBe('Jonas Lindqvist');
  });

  it('refuses deleting a locked team\'s submission and re-linking it', async () => {
    await signedOff();
    const env = M.submissionsFor('TEAM-002')[0];
    if (!env) return;
    const del = await request(buildApp(ASSESSOR)).delete(`/api/assessment/submissions/TEAM-002/${env.envelope_id}`);
    expect(del.status).toBe(409);
    const link = await request(buildApp(ASSESSOR)).patch(`/api/assessment/submissions/TEAM-002/${env.envelope_id}/links`)
      .send({ url: 'https://example.com/x', status: 'skipped' });
    expect(link.status).toBe(409);
  });

  it('refuses withdrawing or correcting a locked round\'s evidence', async () => {
    await signedOff();
    const ev = M.evidenceLogFor('TEAM-002')[0] ?? Object.values(M.scoresFor('TEAM-002') ?? {}).flatMap((d) => d.evidence)[0];
    const id = (ev as { evidence_id?: string } | undefined)?.evidence_id ?? 'EV-none';
    const w = await request(buildApp(LEAD)).post(`/api/assessment/teams/TEAM-002/evidence/${id}/withdraw`).send({ reason: 'wrong team' });
    expect(w.status).toBe(409);
    const c = await request(buildApp(ASSESSOR)).patch(`/api/assessment/teams/TEAM-002/evidence/${id}`).send({ excerpt: 'fixed text' });
    expect(c.status).toBe(409);
  });

  it('refuses changing the lead of a locked round, as the page hides it; a rename still lands', async () => {
    await signedOff();
    const lead = await request(buildApp(LEAD)).patch('/api/assessment/teams/TEAM-002').send({ assessment_lead: 'Someone Else' });
    expect(lead.status).toBe(409);
    expect(lead.body.error).toMatch(LOCKED);
    expect(M.findTeam('TEAM-002')!.assessment_lead).not.toBe('Someone Else');
    const same = M.findTeam('TEAM-002')!.assessment_lead;
    const rename = await request(buildApp(LEAD)).patch('/api/assessment/teams/TEAM-002').send({ name: 'Renamed team', assessment_lead: same });
    expect(rename.status).toBe(200);
  });

  it('refuses adding follow-up questions to a locked round', async () => {
    await signedOff();
    const provider = await import('../../providers/assessment.js');
    await expect(provider.addFollowUps('TEAM-002', '1', ['Who owns this?'])).rejects.toThrow(LOCKED);
  });

  it('does not apply a run that completes after sign-off, and says so on the run', async () => {
    await signedOff();
    const provider = await import('../../providers/assessment.js');
    const seed = M.runs()[0]!;
    M.runsFixture.rows().push({ ...seed, id: 'RUN-LATE', team_id: 'TEAM-002', status: 'running', command: 'score-dimensions', args: {} });
    const before = JSON.stringify(M.scoresFor('TEAM-002'));
    const entry = {
      dimension_id: '1', is_na: false, suggested_level: 4, confidence: 'high', rationale: 'late', evidence_excerpts: [],
      follow_up_questions: [], na_claimed: false, self_claimed_level: null, evidence_class: null, cap_applied: false,
    };
    const out = await provider.completeRun('RUN-LATE', { status: 'completed', scoring_log: [entry as never] });
    expect(out.ok).toBe(true);
    const run = M.runs().find((r) => r.id === 'RUN-LATE')!;
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/^Its results were not applied: Round 1 of .+ signed off by Jonas Lindqvist/);
    expect(JSON.stringify(M.scoresFor('TEAM-002'))).toBe(before);
  });

  it('does not apply a mock-timer run that finishes after sign-off', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const provider = await import('../../providers/assessment.js');
      const launched = await provider.launchRun('score-dimensions', {}, 'TEAM-002', 'u-asha');
      expect(launched.ok).toBe(true);
      const team = M.findTeam('TEAM-002')!;
      team.current_round = { number: 1, opened_at: team.created_at, opened_by: 'x', reason: null, signed_off_at: '2026-12-01T00:00:00Z', signed_off_by: 'Jonas Lindqvist' };
      const before = JSON.stringify(M.scoresFor('TEAM-002'));
      await jest.advanceTimersByTimeAsync(10_000);
      const run = M.runs().find((r) => r.id === (launched as { run_id: string }).run_id)!;
      expect(run.status).toBe('failed');
      expect(run.error).toMatch(/not applied/);
      expect(JSON.stringify(M.scoresFor('TEAM-002'))).toBe(before);
    } finally { jest.useRealTimers(); }
  });
});

// AT-2 leftovers: a publication and a sign-off tell the team's assessors (its
// roster's lead and contributors, and its named lead), never the actor, with a
// link that opens the publication.
describe('publishing tells the team', () => {
  afterEach(() => setNotificationSink(null));
  const settle = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 20)); };

  it('rings the assessors on a publication and on a sign-off, linking to it, and never the actor', async () => {
    const sent: Array<{ userId: string; title: string; type: string; href?: string }> = [];
    setNotificationSink({ notifyUser: async (userId, input) => { sent.push({ userId, title: input.title, type: input.type, href: input.action?.href }); } });
    const pub = (await request(buildApp(PROGRAM_LEAD)).post(PUB('TEAM-002')).send({ note: 'Q4' })).body.publication;
    await settle();
    const name = M.findTeam('TEAM-002')!.name;
    expect(sent).toEqual([{ userId: 'u-jonas', type: 'assessment-team-published', title: `Farah Osei published ${name}'s result`,
      href: `/assessment/teams/TEAM-002?tab=rounds&publication=${pub.id}` }]);
    sent.length = 0;
    const signed = (await request(buildApp(PROGRAM_LEAD)).post(PUB('TEAM-002')).send({ sign_off: true })).body.publication;
    await settle();
    expect(sent).toEqual([{ userId: 'u-jonas', type: 'assessment-team-signed-off', title: `Farah Osei signed off round 1 of ${name}`,
      href: `/assessment/teams/TEAM-002?tab=rounds&publication=${signed.id}` }]);
  });

  it('rings nobody when the only assessor is the one who published', async () => {
    const sent: string[] = [];
    setNotificationSink({ notifyUser: async (userId) => { sent.push(userId); } });
    expect((await signOff('TEAM-002')).status).toBe(201);
    await settle();
    expect(sent).toEqual([]);
  });
});

// AT-2 leftovers: the portfolio-wide "Publish report" stores a portfolio
// publication: every team's latest published result as it stands, who, when.
describe('the portfolio report is stored', () => {
  it('stores each team\'s latest publication with who and when, and lists the history newest first', async () => {
    const teamPub = (await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({ note: 'Q4' })).body.publication;
    const res = await request(buildApp(PROGRAM_LEAD)).post('/api/assessment/reports/publish').send({ note: 'Board pack' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ published_by_name: 'Farah Osei', note: 'Board pack' });
    const row = res.body.teams.find((t: { team_id: string }) => t.team_id === 'TEAM-002');
    expect(row).toMatchObject({ publication_id: teamPub.id, round_number: 1, kind: 'report', published_by_name: 'Jonas Lindqvist' });
    const never = res.body.teams.find((t: { team_id: string }) => t.team_id === 'TEAM-003');
    expect(never).toMatchObject({ publication_id: null, published_at: null });
    // A later team publication does not change the stored portfolio publication.
    await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({});
    const list = await request(buildApp(ASSESSOR)).get('/api/assessment/reports/publications');
    expect(list.status).toBe(200);
    expect(list.body.publications).toHaveLength(1);
    expect(list.body.publications[0].teams.find((t: { team_id: string }) => t.team_id === 'TEAM-002').publication_id).toBe(teamPub.id);
    // What the Reports page shows per team: the latest publication now.
    expect(list.body.latest_by_team['TEAM-002']).toMatchObject({ published_by_name: 'Jonas Lindqvist' });
    expect(list.body.latest_by_team['TEAM-002'].publication_id).not.toBe(teamPub.id);
  });

  it('refuses an assessor', async () => {
    expect((await request(buildApp(ASSESSOR)).post('/api/assessment/reports/publish').send({})).status).toBe(403);
  });
});

// A drafted story (ledger CI-9): a lead accepts or discards it (PublishReport); an assessor revises it (ScoreAssessment).
describe('a drafted story is decided by a lead and revised by an assessor', () => {
  const STORY = '/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md';
  const story = () => M.storiesFor('TEAM-001').find((s) => s.filename === 'story-dim1-ci-evidence.md')!;

  it('accept: an assessor is refused, a lead records who and when, and a second decision is a conflict', async () => {
    expect((await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/accept').send({})).status).toBe(403);
    expect(story().review_state).toBe('draft');
    const res = await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/accept').send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ review_state: 'accepted', decided_by: 'u-jonas', decided_by_name: 'Jonas Lindqvist', discard_reason: null });
    expect(story().review_state).toBe('accepted');
    const again = await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/discard').send({ reason: 'changed my mind' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already accepted by Jonas Lindqvist/);
    expect((await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/stories/no-such.md/accept').send({})).status).toBe(404);
  });

  it('discard: needs a reason, keeps it with the lead, and an assessor cannot', async () => {
    expect((await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/discard').send({ reason: 'not useful' })).status).toBe(403);
    expect((await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/discard').send({})).status).toBe(400);
    const res = await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/discard').send({ reason: 'The pipeline history already closes it' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ review_state: 'discarded', decided_by: 'u-jonas', discard_reason: 'The pipeline history already closes it' });
    // The text stays readable after a discard.
    expect((await request(buildApp(ASSESSOR)).get(STORY)).body.markdown).toBe(story().markdown);
  });

  it('revise: an assessor edits it in place and the old text is kept; a role without ScoreAssessment cannot; a decided story cannot be revised', async () => {
    const before = story().markdown;
    expect((await request(buildApp({ role: 'member', sub: 'u-out' })).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/revise').send({ markdown: 'x' })).status).toBe(403);
    expect((await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/revise').send({})).status).toBe(400);
    const res = await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/revise')
      .send({ markdown: '## Close the claim\n\nAsk for branch-protection settings on both repositories.' });
    expect(res.status).toBe(200);
    expect(res.body.markdown).toContain('branch-protection settings on both repositories');
    expect(res.body.revisions).toEqual([expect.objectContaining({ markdown: before, revised_by: 'u-asha', revised_by_name: 'Asha Nair', instruction: null })]);
    // The same text again changes nothing.
    expect((await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/revise').send({ markdown: res.body.markdown })).status).toBe(409);
    await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/accept').send({});
    expect((await request(buildApp(ASSESSOR)).post('/api/assessment/teams/TEAM-001/stories/story-dim1-ci-evidence.md/revise').send({ markdown: 'later' })).status).toBe(409);
  });
});
