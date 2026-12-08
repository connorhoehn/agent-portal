#!/usr/bin/env node
// runtime: node >=22
// deps: none (node built-ins only)
// Check a Cognito app client against what a tenant cutover needs, from the JSON that
// `aws cognito-idp describe-user-pool-client` prints. One line per problem, then a summary. Usage:
//   node scripts/check-app-client.mjs <client.json> --origin <https://tenant origin>
// Exit: 0 no problems, 1 problems found, 2 bad args.
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { origin: { type: "string" } } });
if (!positionals[0] || !a.origin) {
  console.error("usage: check-app-client.mjs <client.json> --origin <https://tenant origin>");
  process.exit(2);
}
const c = JSON.parse(readFileSync(positionals[0], "utf8")).UserPoolClient;
const problems = [];
const callbacks = c.CallbackURLs ?? [];
if (!callbacks.some((u) => u.startsWith(`${a.origin}/`))) problems.push(`no callback URL on ${a.origin}`);
for (const u of callbacks) if (!u.startsWith("https://")) problems.push(`callback URL is not https: ${u}`);
const flows = c.AllowedOAuthFlows ?? [];
if (!flows.includes("code")) problems.push("the authorization-code flow is not allowed");
if (flows.includes("implicit")) problems.push("the implicit flow is allowed; tokens would reach the browser");
const unit = c.TokenValidityUnits?.AccessToken ?? "hours";
const accessMinutes = (c.AccessTokenValidity ?? 1) * (unit === "minutes" ? 1 : unit === "days" ? 1440 : 60);
if (accessMinutes > 60) problems.push(`access tokens last ${accessMinutes} minutes; keep them to 60 or less`);
if (c.PreventUserExistenceErrors !== "ENABLED") problems.push("sign-in errors reveal whether a user exists");
if (c.EnableTokenRevocation !== true) problems.push("token revocation is off, so sign-out cannot end a refresh token");

for (const p of problems) console.log(`- ${p}`);
console.log(`summary: ${c.ClientName}: ${problems.length} problem(s)`);
process.exit(problems.length ? 1 : 0);
