#!/usr/bin/env node
// runtime: node >=22
// deps: none (node built-ins only)
// Tally sign-ins per tenant by identity provider from the auth service's sign-in log (JSON lines of
// { tenant, idp }) and list the tenants that still sign in through the legacy SAML shim. Usage:
//   node scripts/signin-tally.mjs <signins.jsonl>
// Exit: 0 ok, 2 bad args.
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: signin-tally.mjs <signins.jsonl>");
  process.exit(2);
}
// The shim logs service-provider sign-ins as idp "saml" and, since its November release,
// IdP-initiated ones as "saml-idp". Both came through the shim; everything else through Cognito.
const viaShim = (idp) => idp === "saml" || idp.startsWith("saml-");
const tenants = new Map();
for (const line of readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const { tenant, idp } = JSON.parse(line);
  const t = tenants.get(tenant) ?? { cognito: 0, saml: 0 };
  t[viaShim(idp) ? "saml" : "cognito"] += 1;
  tenants.set(tenant, t);
}
const names = [...tenants.keys()].sort();
for (const name of names) {
  const t = tenants.get(name);
  console.log(`${name.padEnd(12)} cognito ${String(t.cognito).padStart(3)}  saml ${String(t.saml).padStart(3)}  ${t.saml ? "still on the shim" : "cut over"}`);
}
const left = names.filter((n) => tenants.get(n).saml > 0);
console.log(`summary: ${names.length} tenants, ${left.length} still on the SAML shim${left.length ? ` (${left.join(", ")})` : ""}`);
