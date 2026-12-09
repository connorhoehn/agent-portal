// Scheduled meetings and past minutes for the mock world (ledger A-6).
//
// Live: scheduled meetings are a memory store (lib/meeting-assistant/schedule.ts) with no durable table yet; minutes are the
// assistant store's. This fixture's rows ARE the schedule store under dev:mock, so `POST /api/__mock/reset` restores it.
//
// The story, Work (orgiq): the Observability Platform team (Vera leads, Nora and Mia, Layla joins late) holds a weekly sync. Last
// week's minutes decided the alerting rollout and OpenTelemetry; this week's sync starts in a few minutes with Milo invited ahead
// by Vera (her budget, on the initiative). Mia's Auth Migration cutover review is tomorrow, without Milo yet.
// Social: Mira's December town hall in the town-hall room has Milo invited; Lena's design crit is tomorrow; last week's town-hall
// planning left minutes.
import { clock, defineFixture } from './core/index.js';
import type { ScheduledMeeting } from '../lib/meeting-assistant/schedule.js';
import type { AssistantRecord, MinutesRecord } from '../lib/meeting-assistant/types.js';

const MIN = 60_000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
/** The next quarter hour at least `leadMin` minutes away (a meeting starts on the quarter, as calendars do). */
function quarterAfter(leadMin: number): number {
  const t = clock.now().getTime() + leadMin * MIN;
  return Math.ceil(t / (15 * MIN)) * 15 * MIN;
}
/** `days` from today at `hour`:`minute` UTC. */
function dayAt(days: number, hour: number, minute = 0): number {
  const d = new Date(clock.now().getTime() + days * DAY); d.setUTCHours(hour, minute, 0, 0); return d.getTime();
}

function schedules(): ScheduledMeeting[] {
  const syncAt = quarterAfter(5);
  return [
    { id: 'sched-obs-weekly', tenant: 'orgiq', lobby: 'orgiq:initiative:p-observability', initiativeId: 'p-observability',
      title: 'Observability weekly sync', agenda: ['Alert routing runbook status', 'OpenTelemetry collector rollout', 'On-call rotation for the holidays'],
      startsAt: syncAt, endsAt: syncAt + 30 * MIN, organizerId: 'u-vera', invitees: ['u-nora', 'u-mia', 'u-layla'],
      milo: { invitedBy: 'u-vera', invitedAt: clock.now().getTime() - 2 * DAY, confirmOverBudget: false, payer: { actorId: 'u-vera', initiativeId: 'p-observability' } },
      joined: null, lastProblem: null },
    { id: 'sched-auth-cutover', tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth-migration', initiativeId: 'p-auth-migration',
      title: 'Auth migration cutover review', agenda: ['Cutover checklist', 'Rollback plan sign-off'],
      startsAt: dayAt(1, 15), endsAt: dayAt(1, 15, 45), organizerId: 'u-mia', invitees: ['u-vera', 'u-nora'],
      milo: null, joined: null, lastProblem: null },
    { id: 'sched-mobile-crit', tenant: 'orgiq', lobby: 'orgiq:initiative:p-mobile-redesign', initiativeId: 'p-mobile-redesign',
      title: 'Mobile redesign: onboarding flow critique', agenda: ['First-run screens', 'Permission prompts'],
      startsAt: dayAt(2, 14), endsAt: dayAt(2, 15), organizerId: 'u-mia', invitees: ['u-layla', 'u-vera'],
      milo: { invitedBy: 'u-mia', invitedAt: clock.now().getTime() - DAY, confirmOverBudget: false, payer: { actorId: 'u-mia', initiativeId: 'p-mobile-redesign' } },
      joined: null, lastProblem: null },
    { id: 'sched-town-hall-dec', tenant: 'social', lobby: 'social:room:town-hall', initiativeId: null,
      title: 'December community town hall', agenda: ['Moderation changes', 'Events for January', 'Open questions from members'],
      startsAt: quarterAfter(120), endsAt: quarterAfter(120) + 45 * MIN, organizerId: 'u-mira', invitees: ['u-lena', 'u-sana'],
      milo: { invitedBy: 'u-mira', invitedAt: clock.now().getTime() - 3 * DAY, confirmOverBudget: false, payer: { actorId: 'u-mira', initiativeId: null } },
      joined: null, lastProblem: null },
    { id: 'sched-design-crit', tenant: 'social', lobby: 'social:room:design-crit', initiativeId: null,
      title: 'Design crit: event badges', agenda: ['Badge shapes', 'Colour for each event type'],
      startsAt: dayAt(1, 17), endsAt: dayAt(1, 17, 30), organizerId: 'u-lena', invitees: ['u-mira', 'u-sana'],
      milo: null, joined: null, lastProblem: null },
  ];
}

export const meetingScheduleFixture = defineFixture<ScheduledMeeting>({
  key: 'meeting-assistant.schedule',
  scenarios: { default: schedules, empty: () => [] },
});

interface Past {
  callId: string; tenant: string; lobby: string; initiativeId: string | null; title: string; daysAgo: number; minutes: number;
  invitedBy: string; attendees: string[]; summary: string; decisions: string[]; topics: string[]; openQuestions: string[];
  actions: Array<{ text: string; owner?: string; due?: string; done?: boolean }>;
}

const NAMES: Record<string, string> = { 'u-vera': 'Vera Green', 'u-nora': 'Nora DaSilva', 'u-mia': 'Mia Singh', 'u-layla': 'Layla Hassan', 'u-mira': 'Mira Okafor', 'u-lena': 'Lena Brandt', 'u-sana': 'Sana Iqbal' };

const PAST: Past[] = [
  { callId: 'mock-meeting-obs-weekly-1', tenant: 'orgiq', lobby: 'orgiq:initiative:p-observability', initiativeId: 'p-observability', title: 'Observability weekly sync',
    daysAgo: 7, minutes: 32, invitedBy: 'u-vera', attendees: ['u-vera', 'u-nora', 'u-mia'],
    summary: 'The team agreed to roll alert routing out to two services first and to standardise on OpenTelemetry for the ingestion service.\n- Alert routing goes to payments and search first, the rest after the holidays\n- OpenTelemetry replaces the vendor agent on ingestion\n- Nora owns the routing runbook; Mia checks the on-call rotation',
    decisions: ['Roll the alert routing out to payments and search first; the other services follow after the holidays.', 'Standardise on OpenTelemetry for the ingestion service and retire the vendor agent there.'],
    topics: ['alerting', 'opentelemetry', 'on-call'], openQuestions: ['Who covers on-call between the 23rd and the 2nd?', 'Do we keep the old dashboards once the collector is live?'],
    actions: [{ text: 'Draft the alert routing runbook for payments and search', owner: 'u-nora', due: 'Friday' }, { text: 'Confirm the holiday on-call rotation with the platform team', owner: 'u-mia', due: 'The 15th' }, { text: 'Share the collector rollout plan in the channel', owner: 'u-vera', done: true }] },
  { callId: 'mock-meeting-auth-plan-1', tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth-migration', initiativeId: 'p-auth-migration', title: 'Auth migration cutover planning',
    daysAgo: 3, minutes: 24, invitedBy: 'u-mia', attendees: ['u-mia', 'u-vera', 'u-nora'],
    summary: 'The cutover moves to a Tuesday morning window with a tested rollback, and session tokens are kept for 24 hours across it.\n- Cutover on a Tuesday, 07:00 to 09:00 UTC\n- Old session tokens stay valid for 24 hours\n- The rollback is rehearsed in staging first',
    decisions: ['Cut over on a Tuesday between 07:00 and 09:00 UTC.', 'Keep old session tokens valid for 24 hours after the cutover.'],
    topics: ['cutover', 'rollback', 'sessions'], openQuestions: ['Do partner integrations need a separate notice?'],
    actions: [{ text: 'Rehearse the rollback in staging', owner: 'u-nora', due: 'Next monday' }, { text: 'Write the customer notice for the maintenance window', owner: 'u-vera', due: 'Thursday' }] },
  { callId: 'mock-meeting-town-hall-plan', tenant: 'social', lobby: 'social:room:town-hall', initiativeId: null, title: 'Town hall planning',
    daysAgo: 2, minutes: 21, invitedBy: 'u-mira', attendees: ['u-mira', 'u-lena', 'u-sana'],
    summary: 'The December town hall will open with the moderation changes, then January events, and keep fifteen minutes for members\' questions.\n- Moderation changes first, presented by Lena\n- Fifteen minutes for open questions\n- Sana collects questions ahead in the Community channel',
    decisions: ['Open the town hall with the moderation changes, presented by Lena.', 'Keep the last fifteen minutes for members\' questions.'],
    topics: ['moderation', 'events', 'questions'], openQuestions: ['Should the town hall be recorded for members in other time zones?'],
    actions: [{ text: 'Collect members\' questions in the Community channel', owner: 'u-sana', due: 'Wednesday' }, { text: 'Prepare three slides on the moderation changes', owner: 'u-lena', due: 'Tuesday' }] },
];

/** Put the past meetings' records and minutes in the assistant store (idempotent: a call that has minutes is left alone). */
export async function seedPastMeetings(store: {
  get(callId: string): Promise<AssistantRecord | null>;
  create(r: AssistantRecord): Promise<{ record: AssistantRecord; created: boolean }>;
  putMinutes(m: MinutesRecord): Promise<{ minutes: MinutesRecord; created: boolean }>;
}): Promise<void> {
  const now = clock.now().getTime();
  for (const p of PAST) {
    if (await store.get(p.callId)) continue;
    const endedAt = now - p.daysAgo * DAY; const startedAt = endedAt - p.minutes * MIN;
    await store.create({
      callId: p.callId, tenant: p.tenant, lobby: p.lobby, initiativeId: p.initiativeId, state: 'left', invitedBy: p.invitedBy, invitedAt: startedAt,
      pausedBy: null, leftAt: endedAt, leftBy: null, acked: p.attendees, attendees: p.attendees, presentAtInvite: p.attendees,
      requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [],
    });
    await store.putMinutes({
      callId: p.callId, tenant: p.tenant, lobby: p.lobby, initiativeId: p.initiativeId, callName: p.title, startedAt, endedAt, invitedBy: p.invitedBy,
      attendees: p.attendees, summary: p.summary, decisions: p.decisions, topics: p.topics, openQuestions: p.openQuestions,
      actionItems: p.actions.map((a) => ({ text: a.text, ...(a.owner ? { ownerUserId: a.owner, ownerName: NAMES[a.owner] } : {}), ...(a.due ? { due: a.due } : {}), ...(a.done ? { done: true } : {}) })),
      lineCount: p.minutes * 9, truncated: false, writer: 'scripted', createdAt: endedAt + MIN, attempts: 1, notifiedAt: endedAt + MIN,
    });
  }
}
