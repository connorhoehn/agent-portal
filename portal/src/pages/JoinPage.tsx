// The candidate's landing (docs/interviews-tenant-plan.md row I2.1; decision 3): the page an interview link opens.
//
// The candidate is not a user, so this page is rendered outside the app entirely (main.tsx mounts it in place of
// the session provider and the app when the path is /join): no shell, no nav, no bell, no tenant chrome, no
// session read, no realtime socket, nothing from the staff bundle's data hooks. It loads nothing from another
// origin and sends no Referer.
//
// The link carries its token in the fragment (/join#<token>), which no browser sends to a server. The page
// takes it, removes it from the address at once, and trades it for a guest cookie (POST
// /api/interview-invite/exchange). A reload has no token and reads the interview on that cookie (GET
// /api/interview-invite/interview). A dead link, whatever the reason, shows one plain page; a link opened since in another
// browser shows its own page with "Continue here" (C-30, CM-64).
//
// Row I2.3 adds the steps after the landing, one at a time in the same quiet layout (pages/join/steps.ts):
// the notice and the three consents, the device check, the waiting room, and "let in" (pages/join/JoinRoom.tsx,
// which round 4 fills with the call). Where the page opens comes from the stored answers and the admission.
// Row I6.4: answers that say no to a part the deployment requires land on the held page instead of the waiting room.
//
// Row I2.4 (the candidate's side): once let in, the room fills the window (JoinRoom, no page frame); when the
// interview ends, or the candidate is turned away mid-call, the ended page says thank you and how to ask for
// deletion in the notice's own words. Nothing about a result.
//
// UI round 2 (lane GUEST): every page but the room shares one centred frame (join/GuestFrame.tsx: the library's
// shell with the tenant's name, a centred PageFrame and the strip of the four walked steps). The waiting page says
// who the candidate is meeting and when.

import { useCallback, useEffect, useState } from 'react';
import { Button, Card, EmptyState, Inline, InlineAlert, KeyValue, LoadingState, Stack, T } from '@connorhoehn/ui-components/shared';
import { GuestStepFrame } from './join/GuestFrame';
import { ConsentStep } from './join/ConsentStep';
import { DeviceCheckStep } from './join/DeviceCheckStep';
import JoinRoom, { type GuestInterview } from './join/JoinRoom';
import { WaitingStep, opensLine } from './join/WaitingStep';
import { HeldStep } from './join/HeldStep';
import { CantMakeTime } from './join/CantMakeTime';
import { LinkDead, readAdmission, readConsents, readRoom } from './join/guestApi.ts';
import { declinedRequired, landingStep, meetingLine, stepAfterConsents, type GuestConsents, type JoinStep } from './join/steps.ts';

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; interview: GuestInterview; consents: GuestConsents; step: JoinStep }
  | { kind: 'dead' } | { kind: 'busy' } | { kind: 'failed' }
  /** Ledger C-30 (CM-64): another browser opened the same link since; this one may continue here. */
  | { kind: 'elsewhere' }
  /** A reload after the interview ended: only the room's read (D1) still answers, with `ended`. */
  | { kind: 'ended' };

const API = '/api/interview-invite';

/** Read the token from the fragment and take it out of the address before anything else happens. */
function takeToken(): string | null {
  const token = window.location.hash.replace(/^#/, '');
  // The address becomes plain /join (a trailing slash too, C-30), with nothing after it.
  if (window.location.hash || window.location.pathname !== '/join') window.history.replaceState(null, '', '/join');
  return token || null;
}

/** No request this page makes carries a Referer, whatever the browser's default. */
function noReferrer(): void {
  let meta = document.querySelector('meta[name="referrer"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'referrer');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', 'no-referrer');
}

async function load(token: string | null): Promise<View> {
  const init: RequestInit = { credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer' };
  // A reload after the interview ended: every other guest read is not-found (and drops the cookie), only the room
  // (D1) still answers, with `ended`. So the room is asked first.
  if (!token) {
    const room = await readRoom();
    if (room.kind === 'room' && room.room.state === 'ended') return { kind: 'ended' };
  }
  const res = token
    ? await fetch(`${API}/exchange`, { ...init, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
    : await fetch(`${API}/interview`, init);
  if (res.ok) {
    let interview = ((await res.json()) as { interview: GuestInterview }).interview;
    // The exchange answers what the link opens; who the candidate meets comes with the read (best effort).
    if (token && !interview.panel) {
      const read = await fetch(`${API}/interview`, init).catch(() => null);
      const fresh = read?.ok ? ((await read.json().catch(() => null)) as { interview?: GuestInterview } | null)?.interview : undefined;
      if (fresh?.panel) interview = { ...interview, panel: fresh.panel };
      if (fresh?.cantMake !== undefined) interview = { ...interview, cantMake: fresh.cantMake };
    }
    try {
      const [consents, admission] = await Promise.all([readConsents(), readAdmission().catch(() => null)]);
      return { kind: 'ready', interview, consents, step: landingStep(consents.answers, admission, consents.required) };
    } catch (error) {
      return error instanceof LinkDead ? { kind: 'dead' } : { kind: 'failed' };
    }
  }
  if (res.status === 404) return deadOrElsewhere(res);
  if (res.status === 429) return { kind: 'busy' };
  return { kind: 'failed' };
}

/** A not-found tells a link opened in another browser (C-30, CM-64) apart from a dead one. */
async function deadOrElsewhere(res: Response): Promise<View> {
  const body = (await res.json().catch(() => ({}))) as { reason?: string };
  return body.reason === 'opened-elsewhere' ? { kind: 'elsewhere' } : { kind: 'dead' };
}

/** Any step that met a not-found asks once more which it was. */
async function whyDead(): Promise<View> {
  const res = await fetch(`${API}/interview`, { credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer' }).catch(() => null);
  return res && res.status === 404 ? deadOrElsewhere(res) : { kind: 'dead' };
}

/** "Continue here": this browser takes the link back, replacing the other one's session, then opens as a reload does. */
async function continueHere(): Promise<View> {
  const res = await fetch(`${API}/reclaim`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer' }).catch(() => null);
  if (!res) return { kind: 'failed' };
  if (res.status === 404) return { kind: 'dead' };
  if (res.status === 429) return { kind: 'busy' };
  return res.ok ? load(null) : { kind: 'failed' };
}

function when(iso: string | null): string {
  if (!iso) return 'The time is still being arranged';
  return new Date(iso).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

const STEP_TITLES: Record<JoinStep, string> = {
  landing: 'Your interview',
  consents: 'Before you join',
  devices: 'Check your camera and microphone',
  waiting: 'Waiting to be let in',
  held: 'Your interview',
  admitted: 'Your interview',
  ended: 'Your interview has ended',
};

export default function JoinPage() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  // The device check runs once per visit; going back to change an answer returns straight to waiting.
  const [devicesChecked, setDevicesChecked] = useState(false);
  const go = useCallback((step: JoinStep) => setView((v) => (v.kind === 'ready' ? { ...v, step } : v)), []);
  const onAdmitted = useCallback(() => go('admitted'), [go]);
  const onAnswersNeeded = useCallback(() => go('consents'), [go]);
  const onHeld = useCallback(() => go('held'), [go]);
  const onEnded = useCallback(() => go('ended'), [go]);
  const onLinkDead = useCallback(() => { void whyDead().then(setView); }, []);

  useEffect(() => {
    noReferrer();
    const token = takeToken();
    let live = true;
    load(token).then((v) => { if (live) setView(v); }, () => { if (live) setView({ kind: 'failed' }); });
    return () => { live = false; };
  }, []);

  if (view.kind === 'loading') return <GuestStepFrame title="Your interview"><LoadingState label="Opening your invitation" /></GuestStepFrame>;

  if (view.kind === 'dead') {
    return (
      <GuestStepFrame title="Your interview">
        <EmptyState title="This link no longer works" body="Ask the person who sent it to you for a new one." testId="join-dead" />
      </GuestStepFrame>
    );
  }

  if (view.kind === 'elsewhere') {
    return (
      <GuestStepFrame title="Your interview">
        <EmptyState title="You opened this interview somewhere else"
          body="Your link was opened in another browser or on another device, so this page stopped. You can carry on there, or continue here instead; the other one then stops."
          actionLabel="Continue here" onAction={() => { setView({ kind: 'loading' }); void continueHere().then(setView); }}
          testId="join-elsewhere" />
      </GuestStepFrame>
    );
  }

  // The ended page draws no strip: every step is behind the candidate (E4 #36).
  if (view.kind === 'ended') return <GuestStepFrame title={STEP_TITLES.ended}><InterviewEnded /></GuestStepFrame>;

  if (view.kind === 'busy' || view.kind === 'failed') {
    return (
      <GuestStepFrame title="Your interview">
        <EmptyState
          title="This page could not open your invitation just now"
          body={view.kind === 'busy' ? 'Wait a minute, then open your link again.' : 'Check your connection, then open your link again.'}
          testId="join-retry"
        />
      </GuestStepFrame>
    );
  }

  const { interview, consents, step } = view;
  // The room fills the window (row I2.4, decision 21): no page frame around the call.
  if (step === 'admitted') return <JoinRoom interview={interview} onEnded={onEnded} transcriptAccepted={consents.answers.transcription} />;
  return (
    <GuestStepFrame title={STEP_TITLES[step]} description={`${interview.opening.title} · ${interview.round.name}`} {...(step === 'ended' ? {} : { step })} fill={step === 'consents'} role={interview.opening.title}>
      {step === 'landing' && (
        <Stack gap="md">
          <Card padding="lg" data-testid="join-interview">
            {/* Stacked: each value has the card's whole width, so "When" and "Role" read in full on a phone (C-30, CA-6). */}
            <KeyValue layout="stack" aria-label="Your interview" data-testid="join-interview-facts"
              items={[
                { label: 'Role', value: interview.opening.title },
                { label: 'Round', value: interview.round.name },
                { label: 'Length', value: `${interview.round.minutes} minutes` },
                { label: 'When', value: when(interview.scheduledAt) },
              ]}
            />
          </Card>
          {/* C-30 (CM-63): opened well before the time. The steps can be done now; the waiting room opens later. */}
          {interview.doorOpensAt && (
            <InlineAlert tone="info" data-testid="join-early">
              Your interview is on {when(interview.scheduledAt)}. You can answer the questions now, and come back from {opensLine(interview.doorOpensAt)} to join.
            </InlineAlert>
          )}
          <T size="sm" tone="secondary" data-testid="join-next">
            Before you join, you will read how the call is recorded and transcribed, answer three questions, and check your camera and microphone.
          </T>
          <Inline gap="sm">
            <Button variant="primary" onClick={() => go('consents')} data-testid="join-continue">Continue</Button>
          </Inline>
          <CantMakeTime sentAt={interview.cantMake?.sentAt ?? null} onLinkDead={onLinkDead} />
        </Stack>
      )}
      {step === 'consents' && (
        <ConsentStep
          consents={consents}
          onLinkDead={onLinkDead}
          onSaved={(saved) => setView((v) => (v.kind === 'ready' ? { ...v, consents: saved, step: stepAfterConsents(devicesChecked, saved) } : v))}
          onBack={(held) => setView((v) => (v.kind === 'ready' ? { ...v, consents: held, step: stepAfterConsents(devicesChecked, held) } : v))}
          onAdmitted={onAdmitted}
        />
      )}
      {step === 'devices' && (
        <DeviceCheckStep onBack={() => go('consents')} onContinue={() => { setDevicesChecked(true); go('waiting'); }} />
      )}
      {step === 'waiting' && (
        <WaitingStep meeting={meetingLine(interview.panel)} when={when(interview.scheduledAt)} minutes={interview.round.minutes}
          onAdmitted={onAdmitted} onAnswersNeeded={onAnswersNeeded} onHeld={onHeld} onLinkDead={onLinkDead}
          onChangeAnswers={() => go('consents')} />
      )}
      {step === 'held' && <HeldStep declined={declinedRequired(consents.answers, consents.required)} onChangeAnswers={() => go('consents')} />}
      {step === 'ended' && <InterviewEnded />}
    </GuestStepFrame>
  );
}

/** The ended page: thanks, that it is over, and how to ask for deletion in the notice's own words. Nothing about a result. */
function InterviewEnded() {
  return (
    <Stack gap="md" data-testid="join-ended">
      <Card padding="lg">
        <Stack gap="sm">
          <T size="base" weight="semibold" as="p">Thank you for your time.</T>
          <T size="sm" as="p">The interview is over and its call has closed. You can close this page.</T>
        </Stack>
      </Card>
      <T size="sm" tone="secondary" as="p" data-testid="join-ended-deletion">
        To have your recording and transcript deleted, ask the person who sent you your interview link. They are removed within 30 days.
      </T>
    </Stack>
  );
}
