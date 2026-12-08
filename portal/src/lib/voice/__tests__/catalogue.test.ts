import test from 'node:test';
import assert from 'node:assert/strict';
import { DECIDE_RESOLVERS } from '../records.ts';
import { ACTIVITY_SCOPES, COMPUTER_ACTIONS, DECIDE_ACTIONS, GET_PARTS, LIST_KINDS, OPEN_KINDS, SUMMARY_KINDS, NAVIGATE_PAGE_IDS, QUEUE_WORK_ACTIONS, QUEUE_WORK_KINDS, SEARCH_ACTIONS, SEARCH_RECORD_TYPES, VOICE_TENANTS, VOICE_TOOLS, activityScopes, getParts, listKinds, openKinds, summaryKinds, navigatePageIds, queueWorkKinds, searchRecordTypes } from '../catalogue.ts';
import { voicePage, hashToolArgs } from '../tools.ts';
import { commandAllowedBy, composeCommand } from '../actions.ts';
import { PALETTE, middlewareVoice } from './voiceHarness.ts';
import { CREATE_ACTIONS, CREATE_FIELDS } from '../catalogue.ts';

interface MwTool { name: string; parameters: unknown; kind: string; backing: string; confirm: boolean; action: string | null; says: string; tenants: readonly string[]; noConfirm?: unknown; actionBy?: unknown; confirmBy?: unknown; clickFor?: unknown; sayToConfirm?: unknown }
interface MwCatalogue {
  VOICE_TOOLS: MwTool[];
  NAVIGATE_PAGES: Array<{ id: string; path: string; tenants: readonly string[]; roles?: readonly string[]; seatHolders?: boolean }>;
  toolsForTenant(t: string, opts?: { role?: string; holdsSeats?: boolean }): MwTool[];
  navigatePageIds(tenant: string | null, role?: string, holdsSeats?: boolean): string[];
  OPEN_KINDS: Record<string, readonly string[]>;
  hashToolArgs(a: unknown): string;
  VOICE_TENANTS: readonly string[];
  SEARCH_RECORD_TYPES: Record<string, readonly string[]>;
  SEARCH_ACTIONS: Record<string, string>;
  ACTIVITY_SCOPES: Record<string, readonly string[]>;
  QUEUE_WORK_KINDS: Record<string, readonly string[]>;
  QUEUE_WORK_ACTIONS: Record<string, string>;
  LIST_KINDS: Record<string, readonly string[]>;
  GET_PARTS: Record<string, readonly string[]>;
  SUMMARY_KINDS: Record<string, readonly string[]>;
  RUN_COMMAND_PHRASES: readonly string[];
  COMPUTER_ACTIONS: Record<string, string>;
  DECIDE_ACTIONS: Record<string, Record<string, Record<string, string>>>;
  RUN_COMMAND_PHRASE_COMMANDS: Record<string, string>;
  commandAllowedBy(prefixes: readonly string[], command: string): boolean;
}

test('the portal catalogue matches the middleware one the session is minted with', async () => {
  const mw = await middlewareVoice<MwCatalogue>('catalogue.ts');
  assert.deepEqual(VOICE_TOOLS.map((t) => t.name), mw.VOICE_TOOLS.map((t) => t.name));
  for (const mine of VOICE_TOOLS) {
    const theirs = mw.VOICE_TOOLS.find((t) => t.name === mine.name)!;
    assert.deepEqual(mine.parameters, theirs.parameters, `${mine.name} schema`);
    for (const k of ['kind', 'backing', 'confirm', 'action', 'says'] as const) assert.equal(mine[k], theirs[k], `${mine.name}.${k}`);
    assert.deepEqual([...mine.tenants], [...theirs.tenants], `${mine.name} tenants`);
    assert.deepEqual(mine.noConfirm, theirs.noConfirm, `${mine.name} noConfirm`);
    assert.deepEqual([mine.confirmBy, mine.clickFor, mine.sayToConfirm], [theirs.confirmBy, theirs.clickFor, theirs.sayToConfirm], `${mine.name} confirm policy (G40)`);
    assert.deepEqual(mine.actionBy, theirs.actionBy, `${mine.name} actionBy`);
  }
  assert.deepEqual(COMPUTER_ACTIONS, mw.COMPUTER_ACTIONS);
  assert.deepEqual(DECIDE_ACTIONS, mw.DECIDE_ACTIONS);
  // Every kind decide offers has a resolver that reads its row again, and nothing else does.
  for (const tenant of Object.keys(DECIDE_ACTIONS)) assert.deepEqual(Object.keys(DECIDE_RESOLVERS[tenant] ?? {}).sort(), Object.keys(DECIDE_ACTIONS[tenant]!).sort(), `${tenant} decide resolvers`);
  assert.deepEqual(NAVIGATE_PAGE_IDS.map((p) => ({ id: p.id, tenants: [...p.tenants], roles: p.roles })), mw.NAVIGATE_PAGES.map((p) => ({ id: p.id, tenants: p.tenants, roles: p.roles })));
  assert.deepEqual(OPEN_KINDS, mw.OPEN_KINDS);
  assert.deepEqual([...VOICE_TENANTS], [...mw.VOICE_TENANTS]);
  assert.deepEqual(SEARCH_RECORD_TYPES, mw.SEARCH_RECORD_TYPES);
  assert.deepEqual(SEARCH_ACTIONS, mw.SEARCH_ACTIONS);
  assert.deepEqual(ACTIVITY_SCOPES, mw.ACTIVITY_SCOPES);
  assert.deepEqual(QUEUE_WORK_KINDS, mw.QUEUE_WORK_KINDS);
  assert.deepEqual(QUEUE_WORK_ACTIONS, mw.QUEUE_WORK_ACTIONS);
  assert.deepEqual(LIST_KINDS, mw.LIST_KINDS);
  assert.deepEqual(GET_PARTS, mw.GET_PARTS);
  assert.deepEqual(SUMMARY_KINDS, mw.SUMMARY_KINDS);
  for (const tenant of mw.VOICE_TENANTS) {
    const tools = mw.toolsForTenant(tenant);
    const page = tools.find((t) => t.name === 'open')!.parameters as { properties: { page: { enum: string[] }; kind: { enum: string[] } } };
    assert.deepEqual(navigatePageIds(tenant), page.properties.page.enum, `open page enum in ${tenant}`);
    assert.deepEqual(openKinds(tenant), page.properties.kind.enum, `open kind enum in ${tenant}`);
    const search = tools.find((t) => t.name === 'search')!.parameters as { properties: { type: { enum: string[] } } };
    assert.deepEqual(searchRecordTypes(tenant), search.properties.type.enum, `search enum in ${tenant}`);
    const activity = tools.find((t) => t.name === 'activity')?.parameters as { properties: { scope: { enum: string[] } } } | undefined;
    if (activity) assert.deepEqual(activityScopes(tenant), activity.properties.scope.enum, `activity enum in ${tenant}`);
    else assert.deepEqual(activityScopes(tenant), [], `${tenant} is offered no activity tool`);
    const list = tools.find((t) => t.name === 'list')!.parameters as { properties: { kind: { enum: string[] } } };
    assert.deepEqual(listKinds(tenant), list.properties.kind.enum, `list enum in ${tenant}`);
    const get = tools.find((t) => t.name === 'get')!.parameters as { properties: { part: { enum: string[] } } };
    assert.deepEqual(getParts(tenant), get.properties.part.enum, `get parts in ${tenant}`);
    const sum = tools.find((t) => t.name === 'summary')!.parameters as { properties: { kind: { enum: string[] } } };
    assert.deepEqual(summaryKinds(tenant), sum.properties.kind.enum, `summary kinds in ${tenant}`);
    const work = tools.find((t) => t.name === 'queue_work')?.parameters as { properties: { kind: { enum: string[] } } } | undefined;
    if (work) assert.deepEqual(queueWorkKinds(tenant), work.properties.kind.enum, `queue_work enum in ${tenant}`);
    else assert.deepEqual(queueWorkKinds(tenant), [], `${tenant} is offered no queue_work tool`);
  }
});

test('every open page id resolves to the palette entry with the same path the middleware names, and the mint offers each role exactly the pages the palette shows it', async () => {
  const mw = await middlewareVoice<MwCatalogue>('catalogue.ts');
  for (const p of mw.NAVIGATE_PAGES) {
    for (const tenant of p.tenants.includes('*') ? mw.VOICE_TENANTS : p.tenants) {
      const entry = voicePage(PALETTE, p.id, tenant);
      assert.ok(entry, `${p.id} has a palette entry in ${tenant}`);
      assert.equal(entry.path, p.path, `${p.id} in ${tenant}`);
    }
  }
  // The table is the palette: every row, its tenant and its roles (V2-2 gave all 109 a pageId), plus the workspace picker.
  assert.deepEqual(mw.NAVIGATE_PAGES.filter((p) => p.id !== 'workspaces').map((p) => [p.id, p.path, p.roles ?? null]), PALETTE.pages.map((p) => [p.pageId, p.path, p.roles ?? null]));
  // The enum a session is minted with is exactly what isPageVisible shows that role in that tenant.
  const roles: Record<string, string[]> = { orgiq: ['member', 'sme', 'program-owner', 'org-leader', 'hr-admin', 'admin'], social: ['participant', 'moderator', 'community-admin'],
    assessment: ['assessor', 'lead-assessor', 'program-lead'], pipelines: ['author', 'operator', 'pipeline-admin'], access: ['requester', 'approver', 'access-admin'] };
  for (const tenant of mw.VOICE_TENANTS) {
    for (const role of roles[tenant]!) {
      const offered = (mw.toolsForTenant(tenant, { role }).find((t) => t.name === 'open')!.parameters as { properties: { page: { enum: string[] } } }).properties.page.enum;
      const visible = [...new Set(PALETTE.pages.filter((p) => PALETTE.visible(p, tenant, role) && (p.tenant === tenant || p.tenant === 'universal' || (p.tenant === 'admin' && tenant === 'orgiq'))).map((p) => p.pageId!))];
      assert.deepEqual([...offered].sort(), [...visible, 'workspaces'].sort(), `${tenant}/${role}`);
      assert.deepEqual(navigatePageIds(tenant, role), offered, `the dock's copy, ${tenant}/${role}`);
    }
  }
});

test('My interviews follows the seat a hiring manager holds, in the middleware and the dock alike (ledger C-7)', async () => {
  const mw = await middlewareVoice<MwCatalogue>('catalogue.ts');
  // The seat pages are the palette's seat pages.
  assert.deepEqual(mw.NAVIGATE_PAGES.filter((p) => p.seatHolders).map((p) => p.id), PALETTE.pages.filter((p) => (p as { seatHolders?: boolean }).seatHolders).map((p) => p.pageId));
  assert.ok(!mw.navigatePageIds('interviews', 'hiring-manager').includes('my-interviews'));
  assert.ok(mw.navigatePageIds('interviews', 'hiring-manager', true).includes('my-interviews'));
  assert.deepEqual(navigatePageIds('interviews', 'hiring-manager', true), mw.navigatePageIds('interviews', 'hiring-manager', true));
  // Holding seats adds only the seat pages.
  assert.deepEqual(mw.navigatePageIds('interviews', 'hiring-manager', true).filter((id) => !mw.navigatePageIds('interviews', 'hiring-manager').includes(id)), ['my-interviews']);
});

test('the dock hashes arguments exactly as the middleware does', async () => {
  const mw = await middlewareVoice<MwCatalogue>('catalogue.ts');
  for (const args of [{ query: 'Kubernetes experts', limit: 5 }, { b: [1, { z: 1, a: null }], a: 'x' }, {}, 'raw']) {
    assert.equal(await hashToolArgs(args), mw.hashToolArgs(args));
  }
});

test('the mint filters computer run phrases by the same commands and the same prefix rule the dock checks (G9)', async () => {
  const mw = await middlewareVoice<MwCatalogue>('catalogue.ts');
  for (const phrase of mw.RUN_COMMAND_PHRASES) {
    assert.equal(composeCommand(phrase, { since: 'yesterday' }), mw.RUN_COMMAND_PHRASE_COMMANDS[phrase], phrase);
  }
  const lists = [['git log', 'ls'], ['npm test'], ['npm'], ['pwd '], ['git'], []];
  for (const prefixes of lists) {
    for (const command of [...Object.values(mw.RUN_COMMAND_PHRASE_COMMANDS), 'pwd', 'npm run lint', 'git log --since=3.days.ago --oneline']) {
      assert.equal(commandAllowedBy(prefixes, command), mw.commandAllowedBy(prefixes, command), `${command} under ${prefixes.join(',')}`);
    }
  }
});

test('an action tool reaches only routes the inventory decides confirm (or open, the shell tab); everything it reads is a read', async () => {
  const { readFile } = await import('node:fs/promises');
  const inv = JSON.parse(await readFile(new URL('../../../../../docs/voice-tool-inventory.json', import.meta.url), 'utf8')) as {
    rows: Array<{ method: string; path: string; coveredBy: string[]; v2: { decision: string | null; tool: string | null } }>;
  };
  const actionTools = new Set(VOICE_TOOLS.filter((t) => t.confirm).map((t) => t.name));
  let writes = 0;
  for (const r of inv.rows) {
    for (const tool of r.coveredBy.filter((t) => actionTools.has(t))) {
      const where = `${tool}: ${r.method} ${r.path}`;
      if (r.method === 'GET') assert.ok(['read', 'n/a'].includes(r.v2.decision ?? ''), `${where} is a ${r.v2.decision}`);
      // A write the inventory decides `read` writes nothing (the access request's preview the card shows).
      else { assert.ok(['confirm', 'open'].includes(r.v2.decision ?? '') || (r.v2.decision === 'read' && /\/preview$/.test(r.path)), `${where} is a ${r.v2.decision}`); writes++; }
    }
  }
  assert.ok(writes >= 5, `${writes} write routes checked`);
});

test('G55: create kinds, their dock actions and field sets match the middleware; Work offers document, whiteboard and deck, and queue_work takes the deck focus', async () => {
  const mw = await middlewareVoice<{ CREATE_ACTIONS: unknown; CREATE_FIELDS: unknown; toolsForTenant(t: string): Array<{ name: string; description: string; parameters: { properties: Record<string, unknown> } }> }>('catalogue.ts');
  assert.deepEqual(CREATE_ACTIONS, mw.CREATE_ACTIONS);
  assert.deepEqual(CREATE_FIELDS, mw.CREATE_FIELDS);
  const orgiq = mw.toolsForTenant('orgiq');
  assert.match(orgiq.find((t) => t.name === 'create')!.description, /document \(initiative\?, title\?\); whiteboard \(initiative\?, title\?\); deck \(initiative\?, focus\?\)/);
  const work = orgiq.find((t) => t.name === 'queue_work')!;
  assert.ok(work.parameters.properties['focus'], 'queue_work takes focus');
  assert.match(work.description, /scope "this-page" builds it for the initiative in view, and focus carries what it should cover/);
});

test('W-13: the ingest pages open for the org leader as the ingest API reads for them, and stay closed to a member', () => {
  const ingest = NAVIGATE_PAGE_IDS.filter((p) => p.id.startsWith('ingest-'));
  assert.equal(ingest.length, 5);
  for (const p of ingest) {
    assert.deepEqual([...(p.roles ?? [])].sort(), ['hr-admin', 'org-leader'], p.id);
  }
});
