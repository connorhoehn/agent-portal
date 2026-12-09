// The mock world's control routes for Milo that the walks and the scenario suite drive (routes/meeting-assistant-dev.ts):
//   GET  /api/dev/calls/:callId/assistant-audio   the live sink token and what the audio side did (tap simulator)
//   POST /api/dev/calls/:callId/typed-message     hands a typed line to the runtime's typed path
//   POST /api/dev/calls/:callId/assistant-say     approved speech through sayHeldText
//   POST /api/dev/calls/:callId/transcript-lines  injects caption lines into the mock transcript source
// Who may call them: only a caller holding the mock-control credential, and only in the mock world with the assistant on.
// Anywhere else they do not exist (404). The runtime is a stand-in that records what it was handed.
const mockConfig = { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true },
  meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } };
jest.mock('../../config.js', () => ({ config: mockConfig }));

import express from 'express';
import request from '../../test-support/http.js';
import { meetingAssistantDevRouter } from '../meeting-assistant-dev.js';
import { errorHandler } from '../../lib/async-handler.js';
import { setAssistantRuntime, type AssistantRuntime } from '../../lib/meeting-assistant/orchestrator.js';
import { transcriptSource, type RawLine } from '../../lib/meeting-assistant/index.js';

const app = express();
app.use(express.json());
app.use(meetingAssistantDevRouter);
app.use(errorHandler);

const SECRET = 'dev-routes-test-secret';
const typed: Array<[string, string, string]> = [];
const said: Array<[string, string, string]> = [];
// What the mock transcript source delivered to a listener on call-1 (transcript-lines' only effect).
const heard: RawLine[] = [];
let unhear: () => void = () => undefined;
const stub = {
  onTypedMessage: async (callId: string, userId: string, text: string) => { typed.push([callId, userId, text]); },
  sayHeldText: async (callId: string, text: string, by: string) => { said.push([callId, text, by]); return 'spoken'; },
  dispose: async () => undefined,
};

beforeEach(() => {
  process.env['MOCK_CONTROL_SECRET'] = SECRET;
  mockConfig.meetingAssistant.enabled = true; mockConfig.mock.aurora = true;
  typed.length = 0; said.length = 0; heard.length = 0;
  setAssistantRuntime(stub as unknown as AssistantRuntime);
  unhear = transcriptSource().subscribe('call-1', (_callId, line) => { heard.push(line); });
});
afterEach(() => { unhear(); });
afterAll(() => { delete process.env['MOCK_CONTROL_SECRET']; });

describe('the credential', () => {
  it('no credential, or a wrong one, is refused on all four and nothing reaches the runtime or the transcript', async () => {
    for (const auth of [null, 'not-the-secret']) {
      const set = (r: ReturnType<ReturnType<typeof request>['get']>) => (auth === null ? r : r.set('x-mock-control-auth', auth));
      expect((await set(request(app).get('/api/dev/calls/call-1/assistant-audio'))).status).toBe(401);
      expect((await set(request(app).post('/api/dev/calls/call-1/typed-message')).send({ userId: 'alice', text: 'Milo, recap please' })).status).toBe(401);
      expect((await set(request(app).post('/api/dev/calls/call-1/assistant-say')).send({ text: 'Welcome.', by: 'alice' })).status).toBe(401);
      expect((await set(request(app).post('/api/dev/calls/call-1/transcript-lines')).send({ userId: 'alice', text: 'Milo, recap please' })).status).toBe(401);
    }
    expect(typed).toEqual([]);
    expect(said).toEqual([]);
    expect(heard).toEqual([]);
  });

  it('outside the mock world, or with the assistant off, the routes do not exist', async () => {
    for (const off of [() => { mockConfig.meetingAssistant.enabled = false; }, () => { mockConfig.mock.aurora = false; }]) {
      mockConfig.meetingAssistant.enabled = true; mockConfig.mock.aurora = true; off();
      expect((await request(app).get('/api/dev/calls/call-1/assistant-audio').set('x-mock-control-auth', SECRET)).status).toBe(404);
      expect((await request(app).post('/api/dev/calls/call-1/typed-message').set('x-mock-control-auth', SECRET).send({ userId: 'alice', text: 'hi' })).status).toBe(404);
      expect((await request(app).post('/api/dev/calls/call-1/assistant-say').set('x-mock-control-auth', SECRET).send({ text: 'hi', by: 'alice' })).status).toBe(404);
      expect((await request(app).post('/api/dev/calls/call-1/transcript-lines').set('x-mock-control-auth', SECRET).send({ userId: 'alice', text: 'hi' })).status).toBe(404);
    }
    expect(typed).toEqual([]);
    expect(said).toEqual([]);
    expect(heard).toEqual([]);
  });
});

describe('with the credential', () => {
  it('transcript-lines delivers the line to the call\'s listener and answers 202', async () => {
    const res = await request(app).post('/api/dev/calls/call-1/transcript-lines').set('x-mock-control-auth', SECRET).send({ userId: 'alice', text: 'Milo, recap please' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: 1, listeners: 1 });
    expect(heard).toEqual([{ userId: 'alice', text: 'Milo, recap please' }]);
  });

  it('assistant-audio describes the call\'s audio side', async () => {
    const res = await request(app).get('/api/dev/calls/call-1/assistant-audio').set('x-mock-control-auth', SECRET);
    expect(res.status).toBe(200);
    expect(res.body.callId).toBe('call-1');
    expect(res.body).toHaveProperty('token');
    expect((await request(app).get('/api/dev/calls/bad%20id/assistant-audio').set('x-mock-control-auth', SECRET)).status).toBe(400);
  });

  it('typed-message hands the line to the runtime\'s typed path and answers 202', async () => {
    const res = await request(app).post('/api/dev/calls/call-1/typed-message').set('x-mock-control-auth', SECRET).send({ userId: 'alice', text: 'Milo, recap please' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ callId: 'call-1' });
    expect(typed).toEqual([['call-1', 'alice', 'Milo, recap please']]);
    expect((await request(app).post('/api/dev/calls/call-1/typed-message').set('x-mock-control-auth', SECRET).send({ userId: 'alice' })).status).toBe(400);
    expect(typed).toHaveLength(1);
  });

  it('assistant-say speaks approved text and answers the outcome', async () => {
    const res = await request(app).post('/api/dev/calls/call-1/assistant-say').set('x-mock-control-auth', SECRET).send({ text: 'Welcome, everyone.', by: 'alice' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ callId: 'call-1', outcome: 'spoken' });
    expect(said).toEqual([['call-1', 'Welcome, everyone.', 'alice']]);
    expect((await request(app).post('/api/dev/calls/call-1/assistant-say').set('x-mock-control-auth', SECRET).send({ by: 'alice' })).status).toBe(400);
    expect(said).toHaveLength(1);
  });
});
