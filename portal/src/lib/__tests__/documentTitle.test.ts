// S-9: the browser tab names the page and the tenant's own product, never "Work Portal" outside Work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentTitle, tenantForPath } from '../documentTitle.ts';

test('the title is "<page> · <tenant display name>"', () => {
  assert.equal(documentTitle('Dashboard', 'assessment'), 'Dashboard · Assessment');
  assert.equal(documentTitle('Candidates', 'interviews'), 'Candidates · Candidates');
  assert.equal(documentTitle('Initiatives', 'orgiq'), 'Initiatives · Work');
});

test('without a page the title is the tenant name alone', () => {
  assert.equal(documentTitle(null, 'social'), 'Social');
  assert.equal(documentTitle('  ', 'pipelines'), 'Pipelines');
});

test('no tenant title ever says "Work Portal"', () => {
  for (const t of ['orgiq', 'assessment', 'social', 'pipelines', 'access', 'interviews']) {
    assert.doesNotMatch(documentTitle('Page', t), /Work Portal/);
    if (t !== 'orgiq') assert.doesNotMatch(documentTitle('Page', t), /Work/);
  }
});

test('the tenant comes from the route first, then the session', () => {
  assert.equal(tenantForPath('/assessment/teams', 'orgiq'), 'assessment');
  assert.equal(tenantForPath('/interviews/candidates/c-1', 'orgiq'), 'interviews');
  assert.equal(tenantForPath('/iq/projects', 'social'), 'orgiq');
  assert.equal(tenantForPath('/settings', 'access'), 'access');
  assert.equal(tenantForPath('/admin/budgets', null), 'orgiq');
  // A prefix only counts as a whole segment.
  assert.equal(tenantForPath('/accessibility', 'social'), 'social');
});

test('the workspace chooser brands itself with the current tenant and titles its tab, not "WORK"', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../pages/SelectContextPage.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, />\s*Work\s*</, 'no hard-coded "Work" brand');
  assert.doesNotMatch(src, /an Work/);
  assert.match(src, /useDocumentTitle\(/);
});

test('the shell sets the tab title from the trail and the route tenant', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../components/shell/Layout.tsx', import.meta.url), 'utf8');
  assert.match(src, /useDocumentTitle\(crumbItems\.at\(-1\)/);
  const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /Work Portal/);
});
