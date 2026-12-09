// Run with:  cd portal && node --test 'src/components/chat/__tests__/tenantDeck.test.ts'

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deckRefusal, parseTenantDeckText, tenantDeckAdapterOf, tenantDeckCommand } from '../tenantDeck.ts';
import { CONVERSATION_CHAT_COMMANDS, socialChatCommands } from '../chatCommandRegistry.ts';

test('/deck is routed per tenant by the channel, and nowhere else', () => {
  const initiative = tenantDeckAdapterOf('orgiq:initiative:p-auth-migration');
  assert.equal(initiative?.tenant, 'orgiq');
  assert.equal(initiative?.action, 'DispatchAgentRun');
  assert.equal(initiative?.page('d1'), '/iq/decks/d1');
  const run = tenantDeckAdapterOf('pipelines:run:r-9');
  assert.equal(run?.tenant, 'pipelines');
  assert.equal(run?.action, 'RunPipeline');
  assert.equal(run?.page('d1'), '/pipelines/decks/d1');
  assert.equal(tenantDeckAdapterOf('pipelines:run:agent-run:79eed77e')?.targetId, 'agent-run:79eed77e');
  // K-1: an Assessment team's discussion builds the team's review deck.
  const team = tenantDeckAdapterOf('assessment:team:TEAM-002');
  assert.equal(team?.tenant, 'assessment');
  assert.equal(team?.action, 'RunAssessmentAgent');
  assert.equal(team?.page('d1'), '/assessment/decks/d1');
  for (const other of ['orgiq:work:w1', 'pipelines:def:x', 'social:ch:general', 'assessment:team:a:b', 'orgiq:initiative:a:b', '', null]) {
    assert.equal(tenantDeckAdapterOf(other), null, String(other));
  }
});

test('the library grammar: prompt is the title, a preview unless --save, #page tokens are dropped, --from is refused', () => {
  assert.deepEqual(parseTenantDeckText(''), { preview: true, save: false });
  assert.deepEqual(parseTenantDeckText('Q4 status --preview'), { title: 'Q4 status', preview: true, save: false });
  assert.deepEqual(parseTenantDeckText('--preview Q4 #initiative:p-1 status'), { title: 'Q4 status', preview: true, save: false });
  assert.deepEqual(parseTenantDeckText('Q4 status --save'), { title: 'Q4 status', preview: false, save: true });
  assert.match(String(parseTenantDeckText('--from transcript')), /--from does not apply/);
});

test('CO-6: a typed /deck asks for a dry run and stores nothing; --save stores at once; Save deck sends the preview id back', async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const prior = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    const out = body?.dryRun ? { previewId: 'dpv-1', title: 'Q4 status', slides: [{ id: 's1', svg: '<svg/>' }], warnings: [] }
      : body?.previewId ? { deckId: 'ideck-1', revisionId: 'r1', created: true } : { deckId: 'ideck-2', revisionId: 'r2' };
    return new Response(JSON.stringify(out), { status: body?.dryRun ? 200 : 201 });
  }) as never;
  try {
    const ctx = { channel: 'orgiq:initiative:p-1', text: '/deck Q4 status', argumentText: 'Q4 status', deckWriter: true } as never;
    const previewed = await tenantDeckCommand.run(ctx) as unknown as { runId: string; card: { draft: { previewId: string; slides: unknown[] } } };
    assert.equal(previewed.runId, 'dpv-1');
    assert.equal(previewed.card.draft.slides.length, 1);
    assert.deepEqual(calls[0], { url: '/api/initiative-decks/projects/p-1', body: { dryRun: true, title: 'Q4 status', narrative: true } });
    assert.deepEqual(await tenantDeckAdapterOf('orgiq:initiative:p-1')!.save('dpv-1'), { deckId: 'ideck-1', revisionId: 'r1', created: true });
    assert.deepEqual(calls[1]!.body, { previewId: 'dpv-1' });
    const stored = await tenantDeckCommand.run({ ...(ctx as object), argumentText: 'Q4 status --save' } as never) as unknown as { runId: string };
    assert.equal(stored.runId, 'ideck-2');
    assert.deepEqual(calls[2]!.body, { title: 'Q4 status', narrative: true });
  } finally { globalThis.fetch = prior; }
});

test('a reader is refused with the reason, before any request', async () => {
  const ctx = { channel: 'orgiq:initiative:p-1', text: '/deck', argumentText: '', deckWriter: false } as never;
  await assert.rejects(() => tenantDeckCommand.run(ctx), /cannot build an initiative status deck/);
  await assert.rejects(() => tenantDeckCommand.run({ ...(ctx as object), channel: 'pipelines:run:r1' } as never), /cannot build a run report deck/);
  await assert.rejects(() => tenantDeckCommand.run({ ...(ctx as object), channel: 'orgiq:work:w1', deckWriter: true } as never), /not available/);
  assert.match(deckRefusal(tenantDeckAdapterOf('pipelines:run:r1')!), /run pipelines/);
  assert.match(deckRefusal(tenantDeckAdapterOf('assessment:team:TEAM-002')!), /cannot build a review deck/);
});

test('the registry offers /deck to tenant conversations; Social keeps its own', () => {
  assert.ok(CONVERSATION_CHAT_COMMANDS.includes(tenantDeckCommand));
  assert.equal(CONVERSATION_CHAT_COMMANDS.filter(c => c.trigger === '/deck').length, 1);
  const social = socialChatCommands(CONVERSATION_CHAT_COMMANDS[0]!, { ...tenantDeckCommand, label: 'social' });
  assert.ok(!social.includes(tenantDeckCommand));
});

import { buildTenantDeckFromText, isDeckCommand } from '../tenantDeckCompose.ts';

test('the dock composer path: recognises /deck, refuses readers and unsupported pages without a request', async () => {
  assert.ok(isDeckCommand('/deck Q4') && isDeckCommand(' /DECK') && !isDeckCommand('/decker') && !isDeckCommand('deck'));
  assert.match(String(await buildTenantDeckFromText('orgiq:initiative:p-1', '/deck', false)), /cannot build an initiative status deck/);
  assert.match(String(await buildTenantDeckFromText('orgiq:work:w1', '/deck', true)), /not available/);
  assert.match(String(await buildTenantDeckFromText('orgiq:initiative:p-1', '/deck --from transcript', true)), /--from does not apply/);
});

test('K-1: the team page /deck asks the review deck route for a dry run; Save deck sends the preview id back', async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const prior = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    const out = body?.dryRun ? { previewId: 'dpv-2', title: 'Team review', slides: [{ id: 's1', svg: '<svg/>' }], warnings: [], narrative: { requested: true, status: 'unavailable', templatedSlideIds: [] } }
      : { deckId: 'deck-1', revisionId: 'rev-1', created: true };
    return new Response(JSON.stringify(out), { status: body?.dryRun ? 200 : 201 });
  }) as never;
  try {
    const team = tenantDeckAdapterOf('assessment:team:TEAM-002')!;
    const drafted = await team.dryRun({ title: 'Team review', narrative: true });
    assert.equal(drafted.previewId, 'dpv-2');
    assert.match(String(drafted.notice), /scorecard's own words/);
    assert.deepEqual(calls[0], { url: '/api/assessment/teams/TEAM-002/decks', body: { dryRun: true, title: 'Team review' } });
    assert.deepEqual(await team.save('dpv-2'), { deckId: 'deck-1', revisionId: 'rev-1', created: true });
    assert.deepEqual(calls[1]!.body, { previewId: 'dpv-2' });
  } finally { globalThis.fetch = prior; }
});
