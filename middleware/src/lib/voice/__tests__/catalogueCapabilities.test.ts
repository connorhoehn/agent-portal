// V-1: the catalogue is cut per tenant (each session carries only the arguments and values its tenant's kinds take),
// and no tenant lost a capability. fixtures/voice-capabilities-v1.json is every tenant and role's capability set
// (tools, argument paths, enum values) as the catalogue stood before the cut, plus the pages added since on purpose (CO-6: Social's Decks; S-6: Logging in
// Social, Assessment and Access, and Social's Meetings). Against it, today's set is the same
// except for lines the tenant's own tables say it could never use; and every line those tables say it can use is there.

jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true }, auth: {}, cognito: {} } }));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CREATE_FIELDS, UPDATE_ACTIONS, budgetScopes, createKinds, listKinds, queueWorkKinds, updateKinds } from '../catalogue.js';
import { allSignatures } from './capabilitySignature.js';

const BEFORE = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'voice-capabilities-v1.json'), 'utf8')) as Record<string, string[]>;

/** The argument (first path step under the tool, or under its `fields`/`filter` object) a signature line names. */
function argOf(line: string, under: string): string | null {
  if (!line.startsWith(`${under}.`)) return null;
  return line.slice(under.length + 1).split(/[.=[]/)[0]!;
}

/** Why a line the old catalogue had cannot be used in `tenant`, or null when it could. */
function unusable(tenant: string, line: string): string | null {
  const create = argOf(line, 'create.fields');
  if (create) {
    const takes = new Set(createKinds(tenant).flatMap((k) => [...CREATE_FIELDS[k]![0], ...CREATE_FIELDS[k]![1]]));
    return takes.has(create) ? null : `no create kind in ${tenant} takes ${create}`;
  }
  const update = argOf(line, 'update.fields');
  if (update) {
    const kinds = updateKinds(tenant);
    const takes = new Set(kinds.flatMap((k) => Object.keys(UPDATE_ACTIONS[tenant]![k]!)));
    if (kinds.includes('work-item')) takes.add('reason');
    if (kinds.includes('feedback')) takes.add('response');
    if (!takes.has(update)) return `no update kind in ${tenant} takes ${update}`;
    const value = line.startsWith('update.fields.status=') ? line.split('=')[1]! : null;
    if (value) {
      // The update runner (portal records.ts) takes exactly these values per kind.
      const byKind: Record<string, string[]> = {
        'work-item': ['open', 'in_progress', 'in_review', 'done', 'cancelled'], finding: ['dismissed'], feedback: ['resolved', 'dismissed'],
        request: ['withdrawn'], delegation: ['ended'], run: [tenant === 'assessment' ? 'stopped' : 'cancelled'],
      };
      const ok = kinds.filter((k) => UPDATE_ACTIONS[tenant]![k]!['status'] !== undefined).some((k) => byKind[k]?.includes(value));
      return ok ? null : `no update kind in ${tenant} takes status ${value}`;
    }
    return null;
  }
  const filter = argOf(line, 'list.filter');
  if (filter) {
    const kinds = listKinds(tenant);
    if (filter === 'who' && !kinds.includes('work-item') && !kinds.includes('decision')) return `${tenant} lists no work items or decisions (who)`;
    if (filter === 'sprint' && !kinds.includes('work-item')) return `${tenant} lists no work items (sprint)`;
    if (line === 'list.filter.scope=reports' && !kinds.includes('request')) return `${tenant} lists no access requests (reports)`;
    return null;
  }
  const budget = argOf(line, 'budget');
  if (budget) {
    const scopes = budgetScopes(tenant);
    const need: Record<string, string[]> = { initiative: ['me', 'initiative', 'allocations', 'envelopes'], groupBy: ['org'], period: ['initiative', 'org'], sprint: ['envelopes'] };
    return need[budget] && !need[budget]!.some((s) => scopes.includes(s)) ? `no budget scope in ${tenant} takes ${budget}` : null;
  }
  const queue = argOf(line, 'queue_work');
  if (queue) {
    const kinds = queueWorkKinds(tenant);
    if (queue === 'model' && !kinds.includes('dispatch')) return `${tenant} queues no dispatch (model)`;
    if (queue === 'focus' && !kinds.includes('deck')) return `${tenant} queues no deck (focus)`;
    return null;
  }
  return null;
}

describe('V-1: the catalogue per tenant', () => {
  const AFTER = allSignatures();
  const keys = Object.keys(BEFORE);

  it('covers the same tenants and roles as before', () => {
    expect(Object.keys(AFTER).sort()).toEqual([...keys].sort());
    expect(keys.length).toBeGreaterThanOrEqual(5);
  });

  it.each(keys)('%s: nothing added, and only lines its tenant could never use removed', (key) => {
    const tenant = key.split('/')[0]!;
    const before = new Set(BEFORE[key]);
    const after = new Set(AFTER[key]);
    expect([...after].filter((l) => !before.has(l))).toEqual([]);
    const lost = [...before].filter((l) => !after.has(l) && !unusable(tenant, l));
    expect(lost).toEqual([]);
    // Every tool the tenant was offered still is.
    const tools = (s: Set<string>) => [...s].filter((l) => !/[.=[]/.test(l)).sort();
    expect(tools(after)).toEqual(tools(before));
  });

  it('removed what the tenant could not use (the cut is real where it applies)', () => {
    const removed = (key: string) => BEFORE[key]!.filter((l) => !AFTER[key]!.includes(l));
    expect(removed('social/-')).toEqual(expect.arrayContaining(['create.fields.title', 'update.fields.assignee', 'budget.groupBy']));
    expect(removed('orgiq/sme')).toEqual(expect.arrayContaining(['create.fields.privacy', 'update.fields.publish', 'list.filter.scope=reports']));
    expect(removed('access/-')).toEqual(expect.arrayContaining(['update.fields.operations', 'list.filter.sprint']));
  });
});
