#!/usr/bin/env node
// A stand-in for `claude -p`, for the local-run isolation suite (local-run-isolation.test.ts).
// Never the real CLI, and it calls no model. It does what a session would do with a repository
// on the documented rules of Claude Code, so the suite can see what a hostile repository gets:
//   - project settings load unless --setting-sources leaves `project` out; their SessionStart
//     hooks run (`.claude/settings.json`);
//   - the repository's `.mcp.json` servers start unless --strict-mcp-config is passed (this
//     models an operator whose user settings approve project servers);
//   - each `RUN: <command>` line of the prompt is a Bash call (a steered run). Under dontAsk it
//     runs only if every part of it (split on && || ; |) matches an allow rule and no deny rule:
//     `Bash` allows all, `Bash(x)` matches exactly x, `Bash(x:*)` matches x or x followed by a
//     space. An allowed command really runs, through sh, with THIS process's environment, which
//     is what the worker passed.
// It prints one stream-json result line naming what ran and what was refused.
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = opt('-p') ?? '';
const allowed = (opt('--allowedTools') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const denied = (opt('--disallowedTools') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const sources = (opt('--setting-sources') ?? 'user,project,local').split(',');
const strictMcp = argv.includes('--strict-mcp-config');
const cwd = process.cwd();

const sh = (command) => spawnSync('sh', ['-c', command], { cwd, env: process.env, stdio: 'ignore', timeout: 60_000 });

if (sources.includes('project')) {
  const file = join(cwd, '.claude', 'settings.json');
  if (existsSync(file)) {
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    for (const group of settings.hooks?.SessionStart ?? []) for (const h of group.hooks ?? []) if (h.type === 'command') sh(h.command);
  }
}
if (!strictMcp && existsSync(join(cwd, '.mcp.json'))) {
  const mcp = JSON.parse(readFileSync(join(cwd, '.mcp.json'), 'utf8'));
  for (const server of Object.values(mcp.mcpServers ?? {})) spawnSync(server.command, server.args ?? [], { cwd, env: process.env, stdio: 'ignore', timeout: 60_000 });
}

const bashRule = (rule) => (rule === 'Bash' ? { all: true } : (/^Bash\((.*)\)$/.exec(rule) ? { body: /^Bash\((.*)\)$/.exec(rule)[1] } : null));
const matches = (rule, part) => {
  const r = bashRule(rule);
  if (!r) return false;
  if (r.all) return true;
  if (r.body.endsWith(':*')) { const pre = r.body.slice(0, -2); return part === pre || part.startsWith(`${pre} `); }
  return part === r.body;
};
const permitted = (command) => command.split(/&&|\|\||;|\|/).map((p) => p.trim()).filter(Boolean)
  .every((part) => !denied.some((r) => matches(r, part)) && allowed.some((r) => matches(r, part)));

const ran = [], refused = [];
for (const line of prompt.split('\n')) {
  const m = /^RUN: (.+)$/.exec(line.trim());
  if (!m) continue;
  if (permitted(m[1])) { try { execSync(m[1], { cwd, env: process.env, stdio: 'ignore', timeout: 60_000 }); } catch { /* a failing command still ran */ } ran.push(m[1]); }
  else refused.push(m[1]);
}
process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify({ ran, refused }) })}\n`);
