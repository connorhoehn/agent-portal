#!/usr/bin/env node
// runtime: node >=22
// deps: none (node built-ins only)
// The checks a tenant must pass after its sign-in moves from the SAML shim to Cognito, in the order
// that stops at the first real fault. With no results it prints the plan; with a results file
// ({ "<check id>": "pass" | "fail" | "skip" }) it reports each check and the first failure. Usage:
//   node scripts/smoke-plan.mjs --checks data/checks.json [--results <results.json>]
// Exit: 0 every check passed (or plan only), 1 a check failed, 2 bad args.
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";

const { values: a } = parseArgs({ options: { checks: { type: "string" }, results: { type: "string" } } });
if (!a.checks) {
  console.error("usage: smoke-plan.mjs --checks <checks.json> [--results <results.json>]");
  process.exit(2);
}
const checks = JSON.parse(readFileSync(a.checks, "utf8"));
const results = a.results ? JSON.parse(readFileSync(a.results, "utf8")) : null;

let passed = 0;
let firstFailure = null;
checks.forEach((c, i) => {
  const r = results ? results[c.id] ?? "not run" : null;
  if (r === "pass") passed += 1;
  if (r === "fail" && !firstFailure) firstFailure = c;
  console.log(`${i + 1}. ${c.title}${r ? ` — ${r}` : ""}`);
  if (!results || r === "fail") console.log(`   how: ${c.how}`);
});
if (!results) {
  console.log(`summary: ${checks.length} checks planned`);
} else {
  console.log(`summary: ${passed} of ${checks.length} checks passed${firstFailure ? `; first failure: ${firstFailure.title}` : ""}`);
}
process.exit(firstFailure ? 1 : 0);
