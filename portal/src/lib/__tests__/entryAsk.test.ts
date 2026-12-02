// Ledger AC-2 (audit PA-8): the refusal page of a workspace the person cannot enter offers "Ask for access".
// The model decides what it shows from GET /api/access-requests/entry: the button (filed in place, or the
// prefilled Access form for someone who holds an Access role), or the state of the request already filed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entryAskView, type EntryAskData } from '../entryAsk.ts';

const base: EntryAskData = { tenant: 'orgiq', tenantTitle: 'Work', item: { id: 'role:orgiq:member', title: 'Member in Work' }, canEnter: false, usesForm: false, request: null };
const req = (status: string, eligible: string[] = ['Rachel Kowalski']) => ({
  id: 'req-0100', status, submittedAt: '2026-12-02T10:00:00Z',
  steps: [{ step: 1, kind: 'steward', status: status === 'blocked' ? 'waiting' : 'current', eligible: eligible.map((displayName, i) => ({ id: `u-${i}`, displayName, personId: null })) }],
});

test('nothing filed: the button files it in place, and says who decides once sent', () => {
  assert.deepEqual(entryAskView(base), { action: 'file', label: 'Ask for access', status: null });
});

test('an Access role holder opens the prefilled form instead', () => {
  assert.deepEqual(entryAskView({ ...base, usesForm: true }), { action: 'form', label: 'Ask for access', status: null, href: '/access/requests/new?item=role%3Aorgiq%3Amember' });
});

test('a request already open shows its state, not a second button', () => {
  const v = entryAskView({ ...base, request: req('submitted') as never });
  assert.equal(v.action, null);
  assert.equal(v.status, 'You asked for access to Work. Rachel Kowalski decides it; the bell tells you the answer.');
  const blocked = entryAskView({ ...base, request: req('blocked', []) as never });
  assert.equal(blocked.action, null);
  assert.match(blocked.status!, /stopped by a separation-of-duties policy; an access admin decides/);
  const granted = entryAskView({ ...base, request: req('active') as never });
  assert.equal(granted.action, null);
  assert.match(granted.status!, /granted/);
});

test('a closed request (rejected, withdrawn) lets them ask again; no entry item or already in offers nothing', () => {
  assert.equal(entryAskView({ ...base, request: req('rejected') as never }).action, 'file');
  assert.equal(entryAskView({ ...base, item: null }).action, null);
  assert.equal(entryAskView({ ...base, canEnter: true }).action, null);
});
