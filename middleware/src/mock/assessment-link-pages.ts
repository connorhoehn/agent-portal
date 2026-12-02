// AT-6 (audit AS-31): canned copies of the pages the seeded submission links
// to (Notifications Service's form, mock/assessment-content.ts T5_LINKS), so
// "Fetch links" on the mock collects believable content with no network. The
// server reads them through the same extractor a live fetch uses. Invented
// people and example domains only.

export const CANNED_LINK_PAGES: Record<string, string> = {
  'https://wiki.example.com/notifications/release-runbook': `<!doctype html>
<html><head><title>Notifications Service: release runbook</title>
<style>body { font-family: sans-serif; }</style></head>
<body>
<nav>Team wiki / Notifications / Runbooks</nav>
<h1>Notifications Service: release runbook</h1>
<p>Owner: Martina Kovacs. Last reviewed 14 November 2026.</p>
<p>Releases go out every Tuesday and Thursday. The pipeline builds one image per merge to main and promotes the same image through staging to production; nobody rebuilds for production.</p>
<h2>Before a release</h2>
<ul><li>Staging has run the candidate for at least four hours with no new alerts on the delivery-latency dashboard.</li>
<li>The on-call engineer approves the production stage in the pipeline.</li></ul>
<h2>Rolling back</h2>
<p>Re-run the production stage with the previous image tag. A rollback takes about six minutes; we rehearsed it on 3 October and 7 November.</p>
<script>window.analytics = {};</script>
</body></html>`,

  'https://ci.example.com/notifications-service/pipelines/4821': `<!doctype html>
<html><head><title>Pipeline #4821 · notifications-service · passed</title></head>
<body>
<header>CI · notifications-service</header>
<h1>Pipeline #4821 passed</h1>
<p>Triggered by a merge to main (commit 9f3c2e1, "Retry email sends on provider timeouts") on 25 November 2026 at 10:42.</p>
<table><tr><td>build</td><td>passed in 2 min 10 s</td></tr>
<tr><td>unit tests</td><td>passed, 1,284 tests</td></tr>
<tr><td>contract tests</td><td>passed against the templates and preferences services</td></tr>
<tr><td>image scan</td><td>passed, no high findings</td></tr>
<tr><td>deploy to staging</td><td>passed</td></tr></table>
<p>Merges to main are blocked until build, unit tests and contract tests pass.</p>
</body></html>`,
};
