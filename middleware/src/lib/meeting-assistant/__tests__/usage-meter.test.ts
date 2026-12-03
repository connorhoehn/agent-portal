// Milo's per-unit meters (ledger M-5, audit F8): transcription seconds, speech characters and Decide tokens, each booked as its
// own ledger row against the call's payer, never blocking.
jest.mock('../../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));
jest.mock('../store-select.js', () => ({ assistantStore: () => ({ get: async (callId: string) => records.get(callId) ?? null }) }));
jest.mock('../policy.js', () => ({ payerOf: (r: { payer: unknown }) => r.payer }));
jest.mock('../../../providers/spend-ledger.js', () => ({ recordSpend: jest.fn(async () => undefined) }));

import { recordSpend } from '../../../providers/spend-ledger.js';
import {
  TRANSCRIBE_FLUSH_MS, meterDecide, meterSettled, meterSpeech, setMeterSink, speechCostUsd, transcriptionCostUsd, transcriptionMeter, type MeterRow,
} from '../usage-meter.js';

const records = new Map<string, unknown>();
const booked: MeterRow[] = [];

beforeEach(() => {
  booked.length = 0;
  records.clear();
  (recordSpend as jest.Mock).mockClear();
  setMeterSink({ book: async (row) => { booked.push(row); } });
  delete process.env['MILO_TRANSCRIBE_USD_PER_MINUTE'];
  delete process.env['MILO_TTS_USD_PER_1M_CHARS'];
});
afterAll(() => setMeterSink(null));

describe('the rates', () => {
  it('transcription is $0.017 a streamed minute, speech $15 a million characters, both overridable', () => {
    expect(transcriptionCostUsd(60)).toBe(0.017);
    expect(speechCostUsd(1000)).toBe(0.015);
    process.env['MILO_TRANSCRIBE_USD_PER_MINUTE'] = '0.06';
    process.env['MILO_TTS_USD_PER_1M_CHARS'] = '30';
    expect(transcriptionCostUsd(30)).toBe(0.03);
    expect(speechCostUsd(1000)).toBe(0.03);
  });
});

describe('each meter adds the right amount', () => {
  it('transcription: streamed audio is booked in minute rows, and the rest when the stream closes', async () => {
    const m = transcriptionMeter('call-1', 'gpt-live-transcribe');
    for (let ms = 0; ms < TRANSCRIBE_FLUSH_MS; ms += 20) m.streamed(20);
    m.streamed(30_000);
    m.flush();
    m.flush();
    await meterSettled();
    expect(booked).toEqual([
      expect.objectContaining({ callId: 'call-1', kind: 'transcribe', seconds: 60, costUsd: 0.017, model: 'gpt-live-transcribe' }),
      expect.objectContaining({ callId: 'call-1', kind: 'transcribe', seconds: 30, costUsd: 0.0085 }),
    ]);
    expect(booked[0]!.key).not.toBe(booked[1]!.key);
  });

  it('speech: the characters of the line sent to the voice', async () => {
    meterSpeech('call-1', 400, 'openai:gpt-4o-mini-tts:cedar');
    meterSpeech('call-1', 0, 'x');
    await meterSettled();
    expect(booked).toEqual([expect.objectContaining({ kind: 'speech', chars: 400, costUsd: 0.006 })]);
  });

  it('Decide: the tokens at the Decide model\'s row; no usage block books an unknown cost', async () => {
    meterDecide('call-1', 'gpt-5.4-mini', { input: 1000, output: 200 });
    meterDecide('call-1', 'gpt-5.4-mini', null);
    await meterSettled();
    expect(booked).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'decide', tokensIn: 1000, tokensOut: 200, costUsd: 0.00065 }),
      expect.objectContaining({ kind: 'decide', costUsd: null }),
    ]));
  });

  it('a sink that fails never throws into the call', async () => {
    setMeterSink({ book: async () => { throw new Error('ledger down'); } });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => meterSpeech('call-1', 10, 'v')).not.toThrow();
    await meterSettled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ledger down'));
    warn.mockRestore();
  });
});

describe('the ledger row', () => {
  it('charges the call\'s payer under the payer\'s source, keyed under the call', async () => {
    setMeterSink(null);
    records.set('call-1', { payer: { actorId: 'u-wen', initiativeId: 'proj-1', source: 'meeting_assistant' } });
    meterSpeech('call-1', 1000, 'openai:gpt-4o-mini-tts:cedar');
    meterSpeech('call-unknown', 1000, 'v');
    await meterSettled();
    expect(recordSpend).toHaveBeenCalledTimes(1);
    expect(recordSpend).toHaveBeenCalledWith(expect.objectContaining({
      source: 'meeting_assistant', sourceId: expect.stringMatching(/^ma:call-1:speech:[a-f0-9]{16}$/), actorId: 'u-wen', initiativeId: 'proj-1',
      trigger: 'meeting-assistant-speech', costUsd: 0.015, costBasis: 'estimated',
    }));
  });
});
