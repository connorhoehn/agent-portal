// Run: node --test scripts/voice/tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROVIDER_ID_KEYS, redactProviderId } from '../redact-ids.mjs';

const here = (p) => new URL(p, import.meta.url);

test('the account user field is redacted to the form the earlier recordings use', () => {
  assert.equal(redactProviderId('user', 'user-abcdEFGH1234'), 'user-[redacted]');
  assert.equal(redactProviderId('user', ''), 'user-[redacted]');
});

test('other fields and non-string values pass through', () => {
  assert.equal(redactProviderId('id', 'resp_123'), undefined);
  assert.equal(redactProviderId('role', 'user'), undefined);
  assert.equal(redactProviderId('user', { name: 'x' }), undefined);
  assert.equal(redactProviderId('toString', 'x'), undefined);
});

test('every probe that writes a recording redacts provider ids by default', () => {
  for (const probe of ['probe-realtime.mjs', 'probe-voices.mjs', 'probe-middleware-body.mjs']) {
    const src = readFileSync(here(`../${probe}`), 'utf8');
    assert.match(src, /import \{ redactProviderId \} from '\.\/redact-ids\.mjs'/, probe);
    assert.match(src, /const providerId = redactProviderId\(\w+, \w+\);\n\s+if \(providerId !== undefined\) return providerId;/, probe);
  }
});

test('the tracked recording carries no unredacted provider id', () => {
  const lines = readFileSync(here('../../../docs/voice/live-events.jsonl'), 'utf8').split('\n').filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const walk = (v) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) {
        if (Object.hasOwn(PROVIDER_ID_KEYS, k) && typeof x === 'string') {
          assert.equal(x, PROVIDER_ID_KEYS[k], `docs/voice/live-events.jsonl:${i + 1} field ${k} is not redacted`);
        }
        walk(x);
      }
    };
    walk(JSON.parse(line));
  }
});
