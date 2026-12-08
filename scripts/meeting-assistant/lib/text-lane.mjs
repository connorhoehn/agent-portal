// A dry run's lane (ledger M-7): no audio and no provider. Each planned line is handed to the mock world's dev injector
// (POST /api/dev/calls/:callId/transcript-lines) when its speaker would have finished saying it; the middleware's mock listening side
// hears it as that person's finished sentence and its scripted Decide answers it (middleware/src/lib/meeting-assistant/turn/
// scripted-listening.ts, scripted-decide.ts). A line's `dry` behaviour carries over:
//   dry.transcript  false: nothing is heard; a string: that text is heard instead of what was planned
//   dry.call        { name, args }  Decide picks that tool for this sentence
//   dry.reply       { text }        Decide answers in words (a role that may answer freely)
// Anything else in `dry` (frames, follow-ups, echo ids) was the speech-to-speech fake's and means nothing here.

/** About how long a planned line takes to say, when no audio was made for it. */
export const MS_PER_WORD = 330;
export const durationOf = (text) => Math.max(600, String(text).trim().split(/\s+/).filter(Boolean).length * MS_PER_WORD);

export class TextLane {
  constructor({ clock, base, callId, userId, stopAt = Infinity }) {
    Object.assign(this, { clock, base, callId, userId, stopAt });
    this.events = []; this.timers = []; this.started = false; this.posted = [];
  }

  say(atMs, _pcm, { label = '', dry = null, text = '', durationMs } = {}) {
    const ev = { atMs, endMs: atMs + (durationMs ?? durationOf(text)), label, text, who: { userId: this.userId }, dry };
    this.events.push(ev);
    if (this.started) this.schedule(ev);
    return ev;
  }

  /** Audio laid into the lane (an echo through a speaker): words only travel here, so nothing is heard. */
  inject(_pcm, afterMs) { const atMs = this.clock.now() + afterMs; return { atMs, endMs: atMs, injected: true }; }

  /** Start (or, after `stop`, start again): every planned line not yet handed over is scheduled. */
  start() {
    if (this.started) return;
    this.started = true;
    for (const ev of this.events) this.schedule(ev);
  }

  schedule(ev) {
    if (ev.scheduled || ev.dry?.transcript === false || ev.endMs > this.stopAt) return;
    ev.scheduled = true;
    const heard = typeof ev.dry?.transcript === 'string' ? ev.dry.transcript : ev.text;
    const decide = ev.dry?.call ? { tool: ev.dry.call.name, args: ev.dry.call.args ?? {} } : ev.dry?.reply?.text ? { say: ev.dry.reply.text } : undefined;
    const t = setTimeout(() => { void this.post({ userId: this.userId, text: heard, ...(decide ? { decide } : {}) }, ev); }, Math.max(0, ev.endMs - this.clock.now()));
    this.timers.push(t);
  }

  async post(line, ev) {
    ev.posted = true;
    try {
      const r = await fetch(`${this.base}/api/dev/calls/${encodeURIComponent(this.callId)}/transcript-lines`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(line) });
      const json = await r.json().catch(() => null);
      this.posted.push({ text: line.text, status: r.status, listeners: json?.listeners ?? 0, atMs: this.clock.now() });
      ev.heardAt = Date.now();
    } catch (e) { this.posted.push({ text: line.text, status: 0, error: String(e?.message ?? e) }); }
  }

  async stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = []; this.started = false;
    for (const ev of this.events) if (!ev.posted) ev.scheduled = false;
  }
}
