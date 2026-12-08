// MEETING_ASSISTANT_LIVE: off by default, picks the real listening and Decide in the mock world, never in production.
const mockConfig = { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } };
jest.mock('../../../config.js', () => ({ config: mockConfig }));

import { assertLiveFlagAllowed, liveFlagRequested, liveForced } from '../live-flag.js';
import { turnOwnerAvailable } from '../orchestrator.js';

const saved = { live: process.env['MEETING_ASSISTANT_LIVE'], key: process.env['OPENAI_API_KEY'], env: process.env['NODE_ENV'], model: process.env['VOICE_MODEL'], deleg: process.env['LIVE_DELEGATION_MODEL'] };
const restore = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
afterEach(() => {
  restore('MEETING_ASSISTANT_LIVE', saved.live); restore('OPENAI_API_KEY', saved.key); restore('NODE_ENV', saved.env);
  restore('VOICE_MODEL', saved.model); restore('LIVE_DELEGATION_MODEL', saved.deleg);
});

describe('the flag', () => {
  it('is off unless it is 1 or true', () => {
    for (const v of [undefined, '', '0', 'false', 'yes', 'on']) expect(liveFlagRequested({ MEETING_ASSISTANT_LIVE: v })).toBe(false);
    for (const v of ['1', 'true', ' 1 ']) expect(liveFlagRequested({ MEETING_ASSISTANT_LIVE: v })).toBe(true);
  });

  it('means nothing in production, and a process started that way refuses', () => {
    expect(liveForced({ MEETING_ASSISTANT_LIVE: '1', NODE_ENV: 'development' })).toBe(true);
    expect(liveForced({ MEETING_ASSISTANT_LIVE: '1', NODE_ENV: 'production' })).toBe(false);
    expect(() => assertLiveFlagAllowed({ MEETING_ASSISTANT_LIVE: '1', NODE_ENV: 'production' })).toThrow(/NODE_ENV=production/);
    expect(() => assertLiveFlagAllowed({ MEETING_ASSISTANT_LIVE: '1', NODE_ENV: 'development' })).not.toThrow();
    expect(() => assertLiveFlagAllowed({ NODE_ENV: 'production' })).not.toThrow();
  });
});

describe('can the turn owner run here (the invite, invitation back and resume check it)', () => {
  it('in the mock world always: its listening and Decide are scripted', () => {
    delete process.env['MEETING_ASSISTANT_LIVE']; delete process.env['OPENAI_API_KEY'];
    expect(turnOwnerAvailable()).toBe(true);
  });

  it('with the flag on, only with the provider key (its transcriber is the real one); so the invite says 503 without it', () => {
    process.env['MEETING_ASSISTANT_LIVE'] = '1'; process.env['OPENAI_API_KEY'] = 'test-key-not-real';
    expect(turnOwnerAvailable()).toBe(true);
    delete process.env['OPENAI_API_KEY'];
    expect(turnOwnerAvailable()).toBe(false);
  });

  it('the flag means nothing in production', () => {
    process.env['MEETING_ASSISTANT_LIVE'] = '1'; process.env['OPENAI_API_KEY'] = 'test-key-not-real'; process.env['NODE_ENV'] = 'production';
    expect(liveForced()).toBe(false);
  });
});
