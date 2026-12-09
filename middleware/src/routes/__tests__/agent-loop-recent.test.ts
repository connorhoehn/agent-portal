// The pure halves of `GET /agent/recent` and `POST /agent/runs/:id/announce` (routes/agent-loop.ts): which of a
// requester's runs come back after a reload, and the message a finished loop posts. Who is refused on those routes (another
// member, another tenant, anyone but the requester) is proved over HTTP in agent-loop-tenant.test.ts.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', aurora: {}, auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } } }));
jest.mock('../../providers/index.js', () => ({ agentcore: { invokeAgent: jest.fn() } }));

import { RECENT_WINDOW_MS, announceMessageFor, recentRuns } from '../agent-loop.js';
import type { FlowRunRow } from '../../lib/flow-runs/index.js';

const NOW = Date.parse('2026-12-08T12:00:00.000Z');
const row = (id: string, kind: string, extra: Partial<FlowRunRow> = {}): FlowRunRow => ({
  id, tenant: 'orgiq', kind, requestedBy: 'u-1', scope: 'orgiq:project:p-1', status: 'completed', progress: [], input: null, result: null, meta: {},
  error: null, attempts: 1, maxAttempts: 1, leaseOwner: null, leaseExpiresAt: null,
  createdAt: new Date(NOW - 60_000).toISOString(), updatedAt: new Date(NOW).toISOString(), finishedAt: null, ...extra,
});

describe('recentRuns', () => {
  it('keeps unposted results and drops posted, saved, stale and agent-step runs', () => {
    const rows = [
      row('oag-1', 'orgiq.agent', { input: { goal: 'wrap up this thread' }, progress: [{ id: 's1', label: 'Summarize', status: 'completed', ref: { kind: 'summary', runId: 'osm-step' } } as never] }),
      row('osm-step', 'orgiq.summarize'),
      row('osm-posted', 'orgiq.summarize', { meta: { postedAt: '2026-12-08T11:59:00.000Z' } }),
      row('odc-saved', 'orgiq.doc', { meta: { savedAs: 'attachment' } }),
      row('odg-old', 'orgiq.diagram', { createdAt: new Date(NOW - RECENT_WINDOW_MS - 1).toISOString() }),
      row('odg-1', 'orgiq.diagram', { input: { topic: 'cutover order', title: 'Cutover' }, createdAt: new Date(NOW - 120_000).toISOString() }),
    ];
    expect(recentRuns(rows, NOW)).toEqual([
      { runId: 'odg-1', command: 'diagram', instruction: 'cutover order', at: new Date(NOW - 120_000).toISOString() },
      { runId: 'oag-1', command: 'agent', instruction: 'wrap up this thread', at: new Date(NOW - 60_000).toISOString() },
    ]);
  });
});

describe('announceMessageFor', () => {
  it('names each created thing with its way in and who can reach it', () => {
    const run = row('sag-1', 'social.agent', { tenant: 'social', progress: [
      { id: 's1', label: 'Notes', status: 'completed', link: { kind: 'document', label: 'Notes [kickoff].md', href: '/api/uploads/u1' } },
      { id: 's2', label: 'Room', status: 'completed', link: { kind: 'room', label: 'Docs sprint', href: '/social/rooms?room=docs', lobbyName: 'lobby-1' } },
    ] as never });
    const out = announceMessageFor(run)!;
    expect(out.text).toContain('- Document: [Notes kickoff .md](/api/uploads/u1). Anyone in this conversation can open it.');
    expect(out.text).toContain('- Room: [Docs sprint](/social/rooms?room=docs). Open to the whole workspace');
    expect(out.metadata['agentCreated']).toEqual({ runId: 'sag-1', links: [
      { kind: 'document', label: 'Notes [kickoff].md', href: '/api/uploads/u1' }, { kind: 'room', label: 'Docs sprint', href: '/social/rooms?room=docs' }] });
  });
  it('says nothing when no step created anything', () => {
    expect(announceMessageFor(row('oag-2', 'orgiq.agent'))).toBeNull();
  });
});
