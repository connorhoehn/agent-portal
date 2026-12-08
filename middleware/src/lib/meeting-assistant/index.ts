// The meeting assistant (Milo), package 1: flag, stores, caption intake and the detector.
// docs/meeting-assistant-design.md. Routes: routes/meeting-assistant.ts (+ the mock-only
// injector in routes/meeting-assistant-dev.ts).
import { config } from '../../config.js';
import { assistantStore } from './store-select.js';
export { assistantStore };
export { assistantIntake, setAssistantIntake } from './intake-select.js';

export * from './types.js';
export * from './name.js';
export * from './request-counter.js';
export { setAssistantStore } from './store-select.js';
export { transcriptSource, setTranscriptSource, theMockTranscriptSource, mockTranscriptEnabled, TranscriptSourceNotConfigured } from './transcript-source.js';
export { sweepTranscripts, startRetentionSweep, lastGoodRetentionSweepAt } from './retention.js';

/** Off by default (MEETING_ASSISTANT_ENABLED=true). Read per request so tests can flip it. */
export function meetingAssistantEnabled(): boolean { return config.meetingAssistant?.enabled === true; }

export { LineIntake } from './intake.js';
export { MemoryAssistantStore, type AssistantStore } from './store.js';
export { MockTranscriptSource, notConfiguredTranscriptSource, type TranscriptSource } from './transcript-source.js';
export { initiativeOfLobby } from './store.js';
