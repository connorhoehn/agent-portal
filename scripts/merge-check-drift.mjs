#!/usr/bin/env node
// What a recapture changed in the generated files, against the committed copy (HEAD), in words a reviewer can
// check: routes added or removed, captured GET routes whose persona, status or shape moved, write routes whose
// verdict moved, and voice inventory rows added, removed or re-decided. Timestamps and the handler hash are
// ignored. Exit 1 when anything changed (the merge check reports that as drift to review and commit), 0 when
// nothing did.
//
//   node scripts/merge-check-drift.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SNAP = 'middleware/src/mock/core/wire/snapshots';
const FILES = [`${SNAP}/routes.json`, `${SNAP}/wire.json`, `${SNAP}/writes.json`, 'docs/voice-tool-inventory.json'];

const head = (rel) => { try { return JSON.parse(execFileSync('git', ['show', `HEAD:${rel}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })); } catch { return null; } };
const now = (rel) => (existsSync(resolve(ROOT, rel)) ? JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8')) : null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const list = (label, items, max = 25) => {
  if (!items.length) return;
  console.log(`    ${label} (${items.length}):`);
  for (const i of items.slice(0, max)) console.log(`      ${i}`);
  if (items.length > max) console.log(`      … ${items.length - max} more`);
};
function keyed(before, after, describe) {
  const b = before ?? {}, a = after ?? {};
  const added = Object.keys(a).filter((k) => !(k in b));
  const removed = Object.keys(b).filter((k) => !(k in a));
  const changed = Object.keys(a).filter((k) => k in b && !same(a[k], b[k])).map((k) => `${k}: ${describe(b[k], a[k])}`);
  return { added, removed, changed };
}

let drift = 0;
for (const rel of FILES) {
  const before = head(rel), after = now(rel);
  if (same(before, after)) continue;
  const VOLATILE = ['capturedAt', 'serverHandlerSha', 'baseUrl'];
  // The capture time, handler hash and base URL move on every recapture, at the top and inside the inventory's `sources`.
  const strip = (j) => j && Object.fromEntries(Object.entries(j).filter(([k]) => !VOLATILE.includes(k))
    .map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([kk]) => !VOLATILE.includes(kk))) : v]));
  if (same(strip(before), strip(after))) { console.log(`  ${rel}: only the capture time, handler hash or base URL moved`); continue; }
  drift++;
  console.log(`  CHANGED ${rel}`);
  if (rel.endsWith('routes.json')) {
    const key = (r) => `${r.method} ${r.path}`;
    const b = new Set((before?.routes ?? []).map(key)), a = new Set((after?.routes ?? []).map(key));
    list('routes added', [...a].filter((k) => !b.has(k)));
    list('routes removed', [...b].filter((k) => !a.has(k)));
    const moved = (after?.routes ?? []).filter((r) => b.has(key(r)) && (before.routes.find((x) => key(x) === key(r))?.source ?? '') !== r.source).length;
    if (moved) console.log(`    ${moved} route(s) only moved line (source changed)`);
  } else if (rel.endsWith('wire.json')) {
    const d = keyed(before?.routes, after?.routes, (x, y) => {
      const parts = [];
      if (x.persona !== y.persona) parts.push(`persona ${x.persona} -> ${y.persona}`);
      if (x.status !== y.status) parts.push(`status ${x.status} -> ${y.status}`);
      if (!same(x.shape, y.shape)) parts.push('shape changed');
      if (!same(x.skipped, y.skipped)) parts.push(`skipped ${JSON.stringify(x.skipped ?? null)} -> ${JSON.stringify(y.skipped ?? null)}`);
      return parts.join(', ') || 'values changed';
    });
    list('GET routes captured for the first time', d.added); list('GET routes no longer captured', d.removed); list('GET routes whose answer moved', d.changed);
  } else if (rel.endsWith('writes.json')) {
    const verdict = (w) => (w.refused ? `refused:${w.refused.rule}` : w.skipped ? 'skipped' : `sent:${w.status ?? '?'}`);
    const d = keyed(before?.routes, after?.routes, (x, y) => (verdict(x) === verdict(y) ? 'details changed' : `${verdict(x)} -> ${verdict(y)}`));
    list('write routes added', d.added.map((k) => `${k} (${verdict(after.routes[k])})`)); list('write routes removed', d.removed); list('write routes whose verdict moved', d.changed);
  } else {
    const key = (r) => `${r.method ?? ''} ${r.path ?? r.route ?? r.id ?? JSON.stringify(r).slice(0, 60)}`.trim();
    const b = new Map((before?.rows ?? []).map((r) => [key(r), r])), a = new Map((after?.rows ?? []).map((r) => [key(r), r]));
    const decided = (r) => JSON.stringify({ kind: r.kind, actions: r.actions, cedarAction: r.cedarAction, machineAuth: r.machineAuth, writePolicy: r.writePolicy, v2: r.v2 });
    list('inventory rows added', [...a.keys()].filter((k) => !b.has(k)));
    list('inventory rows removed', [...b.keys()].filter((k) => !a.has(k)));
    list('inventory rows re-decided (kind, actions, Cedar action, machine auth, write policy or voice decision)', [...a.keys()].filter((k) => b.has(k) && decided(a.get(k)) !== decided(b.get(k))));
    const other = Object.keys(after ?? {}).filter((k) => k !== 'rows' && !same(strip(before)?.[k], strip(after)[k]));
    if (other.length) console.log(`    other sections changed: ${other.join(', ')}`);
  }
}
if (!drift) console.log('  no drift: the recaptured files match the committed ones');
process.exit(drift ? 1 : 0);
