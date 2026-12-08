// Every interviews setting this deployment runs with (docs/interviews-tenant-plan.md row I6.4; contract F3), for the
// hardening pass, the deploy checklist and the tenant's read-only Settings page (routes/interviews/settings.ts). Each entry calls the reader that already exists, so a
// value here is exactly the value the code uses; nothing is parsed twice and no reader moved.
//
// `value` is what the reader answers with the deployment's environment; `default` is what it answers with the setting
// unset (for the flag and guest realtime that follows the world: on under the mock providers, off on a cluster).
// A bad value shows here as the reader's fallback, and the reader has already warned once about it.

import { interviewsEnabled } from './flag.js';
import { guestRealtimeEnabled } from './invite/realtime.js';
import { DEFAULT_PERIODS, DELETION_DAYS_SETTING, MEDIA_DAYS_SETTING, RECORD_YEARS_SETTING, retentionPeriods } from './retention/periods.js';
import { SOON_MINUTES, SOON_MINUTES_SETTING, soonMinutes } from './soon.js';
import { DOOR_OPENS_MINUTES, DOOR_OPENS_SETTING, doorOpensMinutes } from './invite/door.js';
import { OVERDUE_HOURS, OVERDUE_HOURS_SETTING, overdueHours } from './overdue.js';
import { REQUIRED_CONSENTS_SETTING, requiredConsents } from './consent/required.js';
import { DEFAULT_INTERVIEW_CAP_USD, defaultInterviewCapUsd } from './spend.js';
import { CODE_INTERPRETER_SETTING, RUN_BACKEND_SETTING, runBackend } from './runs/select.js';
import { MILO_RECOMMENDATION_SETTING, miloRecommendationShown } from './milo-recommendation.js';
import { CANDIDATE_CAPTIONS_SETTING, candidateCaptionsOn } from './invite/captions.js';
import { DEFAULT_RUN_PRICE_USD, RUN_PRICE_SETTING, runPriceUsd } from './runs/service.js';

export type SettingValue = boolean | number | string[] | string;

export interface InterviewsSetting {
  name: string;
  value: SettingValue;
  default: SettingValue;
  /** What it governs, in one line, for a checklist. */
  about: string;
}

// The backend the selector picks, as the pad's runner label is derived from it. The selector throws on a value it refuses;
// no executor can be built then, so it reads as `none`, which is what the pad shows.
const backendOf = (env: NodeJS.ProcessEnv): string => { try { return runBackend(env); } catch { return 'none'; } };

const NO_WARN = (): void => undefined;

export type SettingGroup = 'retention' | 'consent' | 'runner' | 'other';
const GROUPS: Readonly<Record<string, SettingGroup>> = {
  [MEDIA_DAYS_SETTING]: 'retention', [RECORD_YEARS_SETTING]: 'retention', [DELETION_DAYS_SETTING]: 'retention',
  [REQUIRED_CONSENTS_SETTING]: 'consent',
  [RUN_BACKEND_SETTING]: 'runner', [CODE_INTERPRETER_SETTING]: 'runner', [RUN_PRICE_SETTING]: 'runner',
};
/** Which part of the Settings page a setting reads under. */
export const settingGroupOf = (name: string): SettingGroup => GROUPS[name] ?? 'other';

/** The settings, in a fixed order. Never throws. */
export function interviewsSettings(env: NodeJS.ProcessEnv = process.env): InterviewsSetting[] {
  const periods = retentionPeriods(env);
  return [
    { name: 'INTERVIEWS_ENABLED', value: interviewsEnabled(env), default: interviewsEnabled({}), about: 'The tenant is on: every interviews route answers.' },
    { name: MEDIA_DAYS_SETTING, value: periods.mediaDays, default: DEFAULT_PERIODS.mediaDays, about: 'Days the recording, transcript, minutes and code log are kept after the interview.' },
    { name: RECORD_YEARS_SETTING, value: periods.recordYears, default: DEFAULT_PERIODS.recordYears, about: 'Years the scorecards, consents and Milo log are kept after the interview.' },
    { name: DELETION_DAYS_SETTING, value: periods.deletionDays, default: DEFAULT_PERIODS.deletionDays, about: 'Days a deletion request may take to finish.' },
    { name: SOON_MINUTES_SETTING, value: soonMinutes(env), default: SOON_MINUTES, about: 'Minutes before the start the starting-soon bell rings.' },
    { name: DOOR_OPENS_SETTING, value: doorOpensMinutes(env), default: DOOR_OPENS_MINUTES, about: 'Minutes before the start the candidate\'s waiting room opens; before then the link says when to come back and nobody is rung.' },
    { name: OVERDUE_HOURS_SETTING, value: overdueHours(env), default: OVERDUE_HOURS, about: 'Hours after a round ends that a seat whose scorecard is not in is reminded, once.' },
    { name: REQUIRED_CONSENTS_SETTING, value: requiredConsents(env), default: requiredConsents({}, NO_WARN), about: 'Consents the call cannot start without (declining is still stored).' },
    { name: 'INTERVIEWS_INTERVIEW_CAP_USD', value: defaultInterviewCapUsd(env), default: DEFAULT_INTERVIEW_CAP_USD, about: 'Dollars an interview may spend when its opening sets no cap.' },
    { name: RUN_PRICE_SETTING, value: runPriceUsd(env), default: DEFAULT_RUN_PRICE_USD, about: 'Dollars held and booked for each run of the code pad (the mock executor\'s price).' },
    { name: MILO_RECOMMENDATION_SETTING, value: miloRecommendationShown(env), default: miloRecommendationShown({}), about: 'The scorecard page, the debrief and the export show the assistant\'s recommendation, kept with each scorecard version (off until the candidate notice covers it); read-only here.' },
    { name: CANDIDATE_CAPTIONS_SETTING, value: candidateCaptionsOn(env), default: candidateCaptionsOn({}), about: 'The candidate may read the live transcript of their own call as captions (off until a notice version says the candidate is shown it); read-only here.' },
    { name: 'INTERVIEWS_GUEST_REALTIME', value: guestRealtimeEnabled(env), default: guestRealtimeEnabled({}), about: 'A candidate may hold a realtime token for the call.' },
    { name: RUN_BACKEND_SETTING, value: backendOf(env), default: backendOf({}), about: 'Who runs the code pad: mock (scripted example output, the pad says "simulated"), docker (a developer\'s machine only) or agentcore (the Code Interpreter below); read-only here.' },
    { name: CODE_INTERPRETER_SETTING, value: String(env[CODE_INTERPRETER_SETTING] ?? '').trim(), default: '', about: 'The AgentCore Code Interpreter the agentcore runner uses; read-only here.' },
  ];
}
