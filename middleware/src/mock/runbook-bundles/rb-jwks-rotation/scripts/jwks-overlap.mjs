#!/usr/bin/env node
// runtime: node >=22 (global fetch)
// deps: none (node built-ins only)
// Before a signing-key rotation retires a key, show which key ids (kid) live tokens still carry and
// whether the published key set still holds each one. Usage:
//   node scripts/jwks-overlap.mjs --jwks <file or https URL> --tokens <kid counts json> [--retire <kid>]
// --tokens is a JSON list of { kid, count } sampled from the auth service's access log.
// Exit: 0 ok, 2 bad args, 1 a live token carries a kid the key set does not publish.
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";

const { values: a } = parseArgs({ options: { jwks: { type: "string" }, tokens: { type: "string" }, retire: { type: "string" } } });
if (!a.jwks || !a.tokens) {
  console.error("usage: jwks-overlap.mjs --jwks <file|url> --tokens <file> [--retire <kid>]");
  process.exit(2);
}
const jwks = a.jwks.startsWith("https://") ? await (await fetch(a.jwks)).json() : JSON.parse(readFileSync(a.jwks, "utf8"));
const published = new Set(jwks.keys.map((k) => k.kid));
const live = JSON.parse(readFileSync(a.tokens, "utf8")).sort((x, y) => y.count - x.count || x.kid.localeCompare(y.kid));

let unpublished = 0;
for (const { kid, count } of live) {
  const ok = published.has(kid);
  if (!ok) unpublished += 1;
  console.log(`${kid.padEnd(16)} ${ok ? "published" : "NOT PUBLISHED"}  ${count} live token(s)${ok ? "" : " (these fail verification now)"}`);
}
for (const kid of [...published].sort()) {
  if (!live.some((t) => t.kid === kid)) console.log(`${kid.padEnd(16)} published  0 live token(s)`);
}
const retiring = a.retire ? live.find((t) => t.kid === a.retire)?.count ?? 0 : null;
console.log(
  `summary: ${published.size} published, ${unpublished} unpublished kid(s) in use` +
    (retiring === null ? "" : `; retiring ${a.retire} now would sign out ${retiring} token(s)`),
);
process.exit(unpublished > 0 ? 1 : 0);
