// The Computers page's instruction bar (ledger CO-7, audit AG-28). The library's default Nudge route resumes an
// agent task on each computer and, when the server says no, counts it as "1 refused" and drops the reason. Here
// every refusal is read in full and told as one sentence: why it was refused and what to do next. Two refusals
// can be acted on from the bar itself: a computer that last ran someone else's conversation starts a new one,
// and a spend the person must confirm goes ahead — each only when the person sends the same text again.
// No React — node:test runs it.

import type { Computer, LabInstruction, LabInstructionOutcome } from '@connorhoehn/ui-components/compute';

/** A task POST: the bar's text, whether to carry on the computer's conversation, and any confirm flag. */
export interface LabTaskBody {
  prompt: string;
  resume: boolean;
  confirmOverAllocation?: true;
  confirmOverEnvelope?: true;
  confirmOverUserBudget?: true;
}

export type LabTaskPost = (sessionId: string, body: LabTaskBody) => Promise<Response>;

type ConfirmFlag = 'confirmOverAllocation' | 'confirmOverEnvelope' | 'confirmOverUserBudget';

/** What the bar does on the next send of the same text to the same computer. */
type Retry = { kind: 'fresh' } | { kind: 'confirm'; flag: ConfirmFlag };

export interface Refusal {
  /** The sentence the person reads: why, then the next step. */
  sentence: string;
  /** Set when sending the same text again is the way forward. */
  retry?: Retry;
}

const CONFIRM_FLAGS: readonly ConfirmFlag[] = ['confirmOverAllocation', 'confirmOverEnvelope', 'confirmOverUserBudget'];

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** "the computer is busy" → "The computer is busy." */
function asSentence(s: string): string {
  const t = s.trim().replace(/[.\s]+$/, '');
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`;
}

const GATE_NAME: Record<string, string> = {
  allocation: "the initiative's allocation",
  envelope: "the team's spend envelope",
  'user-budget': 'your own budget',
};

/** One refused task POST, read as the sentence the bar shows. */
export function refusalFor(status: number, body: Record<string, unknown>): Refusal {
  const error = str(body['error']);
  const message = str(body['message']);
  const code = str(body['code']);

  if (status === 409 && error === 'resume_refused') {
    return {
      sentence: 'This computer last ran someone else\'s conversation, so it cannot carry on theirs. Send it again to start a new conversation here.',
      retry: { kind: 'fresh' },
    };
  }
  const flag = str(body['confirmFlag']);
  if (status === 409 && flag && (CONFIRM_FLAGS as readonly string[]).includes(flag)) {
    const gate = GATE_NAME[str(body['gate']) ?? ''] ?? 'a spend limit';
    return {
      sentence: `${error ? asSentence(error) : `This would go over ${gate}.`} Send it again to go ahead over ${gate}, or ask the initiative's owner to raise it.`,
      retry: { kind: 'confirm', flag: flag as ConfirmFlag },
    };
  }
  if (status === 401) return { sentence: 'Your sign-in has ended. Sign in again, then send it.' };
  if (status === 403 && code === 'NOT_ON_INITIATIVE') {
    return { sentence: 'This computer is charged to an initiative you are not on. Ask its owner to add you, or pick a computer of your own.' };
  }
  if (status === 403 && error === 'Forbidden') {
    return { sentence: 'Your role can see computers but not give them work. Ask an admin for computer access, or ask the computer\'s owner to send it.' };
  }
  if (status === 403 && error?.startsWith('that computer belongs to someone else')) {
    return { sentence: 'This computer belongs to someone else, or to an initiative you are not on. Ask its owner to add you, or pick a computer of your own.' };
  }
  if (status === 403 && error === 'no computer here you can reach') {
    return { sentence: 'This computer is no longer in the fleet. Pick another computer from the list, or create one.' };
  }
  if (status === 403 && str(body['gate'])) {
    return { sentence: `${error ? asSentence(error) : 'A spend limit refused it.'} Ask the initiative's owner to raise the limit, or wait for it to reset.` };
  }
  if (status === 429) {
    const after = typeof body['retryAfterS'] === 'number' ? Math.max(1, Math.ceil(body['retryAfterS'] as number)) : null;
    return { sentence: `Too many runs are going at once. ${after ? `Send it again in ${after} seconds.` : 'Send it again in a moment.'}` };
  }
  if (status === 423) {
    return { sentence: `${error ? asSentence(error) : 'Work is paused here.'} An admin can resume it.` };
  }
  if (status === 400 && code === 'MODEL_NOT_ALLOWED') {
    return { sentence: `${error ? asSentence(error) : 'This computer\'s profile does not allow that model.'} Pick another model, or ask an admin to widen the profile.` };
  }
  if (status === 502 && error === 'wipe_failed') {
    return { sentence: 'The computer could not be cleared for you, so nothing was sent. Send it again, or pick another computer.' };
  }
  if (status === 503 && error?.startsWith('devbox runtime not deployed')) {
    return { sentence: 'No computer runtime is running here, so nothing can take work. A platform operator starts it.' };
  }
  if (status === 404) return { sentence: 'This computer has stopped. Start it again from the list, or pick another one.' };
  const said = message ?? error;
  return { sentence: `${said ? asSentence(said) : `The server refused it (${status}).`} Send it again, or pick another computer.` };
}

/** Wait this long to hear an immediate refusal; a run still going after that counts as taken. */
const GRACE_MS = 1500;

type Heard = { kind: 'taken' } | { kind: 'refused'; refusal: Refusal };

async function hear(post: Promise<Response>, graceMs: number): Promise<Heard> {
  const answer = post.then(async (res): Promise<Heard> => {
    if (res.ok) {
      // The run streams for as long as it lasts; read it to the end so the connection is not cut under it.
      void drain(res);
      return { kind: 'taken' };
    }
    let body: Record<string, unknown> = {};
    try { body = (await res.json()) as Record<string, unknown>; } catch { /* no body */ }
    return { kind: 'refused', refusal: refusalFor(res.status, body) };
  }, (): Heard => ({ kind: 'refused', refusal: { sentence: 'The server could not be reached. Check the connection and send it again.' } }));
  const grace = new Promise<Heard>((resolve) => { setTimeout(() => resolve({ kind: 'taken' }), graceMs); });
  return Promise.race([answer, grace]);
}

async function drain(res: Response): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  try { for (;;) { const { done } = await reader.read(); if (done) return; } } catch { /* the run ended */ }
}

function isLaptop(c: Computer): boolean {
  return c.kind === 'local';
}

/**
 * The bar's route. Remembers, per computer, the text a refusal can be acted on for; sending that same text again
 * starts a new conversation or confirms the spend. One computer refused rejects with its sentence (the bar shows
 * it under "Instruction not sent" and keeps the text); several are summed up in the outcome's detail.
 */
export function createLabInstructRoute(post: LabTaskPost, graceMs = GRACE_MS) {
  const pending = new Map<string, { text: string; retry: Retry }>();

  return async function instruct({ text, computers }: LabInstruction): Promise<LabInstructionOutcome> {
    const vms = computers.filter((c) => !isLaptop(c));
    const laptops = computers.length - vms.length;
    const heard = await Promise.all(vms.map(async (c) => {
      const owed = pending.get(c.sessionId);
      const retry = owed && owed.text === text ? owed.retry : null;
      pending.delete(c.sessionId);
      const body: LabTaskBody = { prompt: text, resume: retry?.kind !== 'fresh' };
      if (retry?.kind === 'confirm') body[retry.flag] = true;
      const h = await hear(post(c.sessionId, body), graceMs);
      if (h.kind === 'refused' && h.refusal.retry) pending.set(c.sessionId, { text, retry: h.refusal.retry });
      return { computer: c, heard: h };
    }));

    const refused = heard.filter((h) => h.heard.kind === 'refused');
    const delivered = heard.length - refused.length;
    const laptopNote = laptops > 0
      ? `${laptops} ${laptops === 1 ? 'laptop' : 'laptops'} skipped: a laptop takes work from its own terminal`
      : null;

    if (delivered === 0 && refused.length === 1 && laptops === 0) {
      const only = refused[0]!.heard;
      throw new Error(only.kind === 'refused' ? only.refusal.sentence : 'The computer refused it.');
    }
    const lines = refused.map(({ computer, heard: h }) => `${computer.label}: ${h.kind === 'refused' ? h.refusal.sentence : ''}`);
    if (laptopNote) lines.push(laptopNote);
    return { delivered, ...(lines.length ? { detail: lines.join(' ') } : {}) };
  };
}

/** The page's POST: the same route and cookies the library's client uses. */
export function fetchLabTask(sessionId: string, body: LabTaskBody): Promise<Response> {
  return fetch(`/api/devbox/${encodeURIComponent(sessionId)}/task`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
  });
}
