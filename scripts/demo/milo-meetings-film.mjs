#!/usr/bin/env node
// "Milo around a meeting": a demo film of the meeting assistant around a SCHEDULED meeting (ledger rows A-6 and M-6), recorded
// headless on the mock world and edited with ffmpeg. One command records and composes:
//
//   node scripts/demo/milo-meetings-film.mjs --out <film folder> --voices <film folder>/voices
//
// The story: Nora's meetings page shows the Observability weekly sync (Milo invited ahead of time by Vera, paid from Vera's budget)
// and the Auth migration cutover review (Milo not invited; Nora invites it and becomes its payer). The weekly sync starts; Vera
// starts the huddle on the Observability Platform initiative and Nora joins; nobody invites Milo, and Milo joins on its own with one
// notice in the call chat. They talk: a decision, an action, "Milo, note that ...", "Milo, what are the actions so far?". Mia joins
// late and asks "Milo, what did I miss?": the call reads "Answered privately for Mia Singh." and her bell has the catch-up. Everyone
// hangs up; Milo leaves and posts the minutes card. Nora opens the meeting page, turns her action into a Work item, and finds the
// meeting under past meetings and the item under "Your action items".
//
// It starts its own middleware (:3945, MEETING_ASSISTANT_ENABLED=true, the dev:mock world) and portal (:5145), refuses ports already
// in use, and stops only what it started. Every person's line is a local Qwen3-TTS CustomVoice clip (preset speakers, fictional
// voices) made beforehand with
//   <mlx-audio venv>/bin/python scripts/demo/interviews-film-voices.py scripts/demo/milo-meetings-film-lines.json <film folder>/voices
// Three modes:
//   (default)    the rehearsal: the call's media server is stubbed (signalling only); each line is handed to the mock transcript
//                injector when its clip ends and the scripted stand-in plays Milo, which answers in the call chat as text.
//   --real-call  a real call through the local `social` compose profile's platform-api and media server: each person is their own
//                Chromium whose camera is their portrait (a still y4m) and whose microphone is a WebAudio stream the script plays
//                each line into when the story reaches it (as interviews-call-film.mjs does). Milo is still the scripted stand-in (no
//                spend): it hears no audio, so each line also goes to the transcript injector; its replies are chat text, unvoiced.
//   --live       the same real call with the provider's live Milo: it hears the call through the media server's taps (nothing is
//                injected) and answers in its own voice, kept from Vera's call socket (<out>/assistant-voice.jsonl) and placed by
//                the compose step. It costs money; it needs the provider key in middleware/.env.
// The real modes need, in the environment: FILM_SOCIAL_SETTINGS (the social profile's settings.json), FILM_MEDIA_ADMIN_TOKEN and
// FILM_SINK_SECRET (the media node's ADMIN_TOKEN and LIVE_CAPTIONS_SHARED_SECRET), and optionally FILM_MEDIA_URL
// (http://127.0.0.1:3901), FILM_SINK_BASE_URL (http://127.0.0.1:3945), FILM_PLATFORM_PORT (23001), FILM_GATEWAY_PORT (28080),
// FILM_VIDEO_PUBLIC_URL (http://localhost:3901), FILM_DEADMAN_MS (20 minutes), FILM_PHOTOS (the portraits' folder).
//
// Nothing in any mode calls a provider except live Milo itself: the people's voices are the Qwen clips, never provider speech.
// Live, with a copied key: FILM_ENV_IS_COPY=1 says middleware/.env is a copy made for the take, removed once the middleware is up.
// --max-minutes <n>: Milo's listening ceiling (default 8 live, 14.5 otherwise).
// Options: --voices <dir> (without it: silent, lines timed by their length; refused in the real modes), --check (one frame per scene in <out>/check),
// --record-only, --compose-only (reuse <out>/timeline.json). Shots for features not on main yet, each skipped unless asked:
// --skip-schedule (Vera scheduling by instruction), --skip-notes-pane (the call's "Notes so far" pane), --skip-minutes-actions
// ("Send to channel" on the meeting page), --skip-deck (the closing "Make a deck" shot). Each such shot is filmed only if its
// control shows; a miss is logged in <out>/notes.json and the take goes on.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

class FilmFailure extends Error {}
const must = (cond, msg) => { if (!cond) throw new FilmFailure(msg); };
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const has = (name) => args.includes(name);
const OUT = flag('--out') ?? process.env.FILM_OUT;
if (!OUT) { console.error('usage: milo-meetings-film.mjs --out <dir> [--voices <dir>] [--check] [--record-only | --compose-only] [--real-call | --live] [--skip-schedule] [--skip-notes-pane] [--skip-minutes-actions] [--skip-deck]'); process.exit(2); }
const LIVE = has('--live');
const REAL_CALL = LIVE || has('--real-call');
const MODE = LIVE ? 'live' : REAL_CALL ? 'real-call' : 'mock';
const DIR = path.resolve(OUT, MODE === 'mock' ? '.' : MODE);
const FINAL = path.join(path.resolve(OUT), MODE === 'mock' ? 'milo-meetings-rehearsal.mp4' : MODE === 'live' ? 'milo-meetings.mp4' : 'milo-meetings-real-call.mp4');
fs.mkdirSync(DIR, { recursive: true });
const COMPOSE = path.join(ROOT, 'scripts', 'demo', 'assistant-film-compose.py');
function compose() {
  const r = spawn('python3', [COMPOSE, '--out', DIR, '--final', FINAL, ...(has('--check') ? ['--check'] : [])], { stdio: 'inherit' });
  return new Promise((resolve) => r.on('exit', (c) => resolve(c ?? 1)));
}
if (has('--compose-only')) process.exit(await compose());

// The real modes need :3945 (the social profile's media node and gateway call this middleware there); a mock rehearsal may move.
const MW_PORT = Number(process.env.FILM_MW_PORT || 3945);
const PORTAL_PORT = Number(process.env.FILM_PORTAL_PORT || 5145);
const PORTAL = `http://localhost:${PORTAL_PORT}`;
const MIDDLEWARE = `http://127.0.0.1:${MW_PORT}`;
const INITIATIVE = '/iq/projects/p-observability';
const MEETINGS = '/iq/meetings';
const SCHEDULED = 'sched-obs-weekly';
const PRE_JOIN_KEY = 'orgiq.call-prejoin.v1';
const STAND_IN_SFU = 'http://meeting-assistant.test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Milo's listening ceiling (the server ends the session by itself past it): short for a live take, which is paid for.
const MAX_MINUTES = Number(flag('--max-minutes') ?? (LIVE ? 8 : 14.5));
const need = (k) => { const v = process.env[k]; if (!v) { console.error(`film: set ${k} for a real call (see the header)`); process.exit(2); } return v; };

// ── The cast: fictional people of the mock world ──
const CAST = {
  vera: { userId: 'u-vera', role: 'org-leader', name: 'Vera Green', label: 'Vera Green · org leader', personId: 'p-002' },
  nora: { userId: 'u-nora', role: 'sme', name: 'Nora DaSilva', label: 'Nora DaSilva · subject expert', personId: 'p-004' },
  mia: { userId: 'u-mia', role: 'program-owner', name: 'Mia Singh', label: 'Mia Singh · program owner', personId: 'p-030' },
  assistant: { name: 'Milo', label: 'Milo' },
};

// ── The words (milo-meetings-film-lines.json) and their clips ──
// The detector reads only exact asks after "Milo," (middleware/src/lib/meeting-assistant/turn/scripted-decide.ts) and lists a line as
// a decision or action only for "we decided", "agreed", "I will"/"I'll", "<Name> will" or "action item:" (minutes.ts), so the talk
// around the asks avoids those words, and a line that names Milo without asking it anything is not handed to the injector.
const LINES = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'demo', 'milo-meetings-film-lines.json'), 'utf8')).lines;
const VOICES = flag('--voices');
if (REAL_CALL && !VOICES) { console.error('film: a real call needs --voices <dir> (the people speak into their microphones)'); process.exit(2); }
const LINE_LUFS = -18;
const AUDIO = path.join(DIR, 'audio');
fs.mkdirSync(AUDIO, { recursive: true });
const loudness = (file) => {
  const r = spawnSync('ffmpeg', ['-nostats', '-hide_banner', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /I:\s+(-?[\d.]+) LUFS/.exec((r.stderr ?? '').split('Summary:').pop() ?? '');
  return m ? Number(m[1]) : null;
};
const duration = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]).toString().trim());
const CLIPS = {};
const takes = VOICES ? JSON.parse(fs.readFileSync(path.join(VOICES, 'takes.json'), 'utf8')) : {};
for (const [id, [who, text]] of Object.entries(LINES)) {
  const t = takes[id];
  if (!t || t.text !== text) {
    if (VOICES) console.log(`  no voice for ${id} (make it: interviews-film-voices.py ... --only ${id}); timed silent`);
    CLIPS[id] = { who, text, file: null, durMs: Math.max(1200, Math.round(text.length * 62)) };
    continue;
  }
  const file = path.join(AUDIO, `${id}.wav`);
  const trimmed = path.join(AUDIO, `${id}.trim.wav`);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', t.kept.file, '-af',
    'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse',
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', trimmed]);
  const lufs = loudness(trimmed);
  const gain = lufs === null ? 0 : Math.max(-12, Math.min(14, LINE_LUFS - lufs));
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', trimmed, '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.89:level=disabled`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', file]);
  fs.rmSync(trimmed, { force: true });
  CLIPS[id] = { who, text, file: path.relative(DIR, file), durMs: Math.round(duration(file) * 1000) };
}
console.log(`film: ${Object.values(CLIPS).filter((c) => c.file).length} of ${Object.keys(CLIPS).length} lines voiced${VOICES ? '' : ' (silent rehearsal)'}`);

// ── Real modes: each person's camera file (their portrait, a still repeated) ──
const PORTRAITS = {};
if (REAL_CALL) {
  const media = path.join(DIR, 'media');
  fs.mkdirSync(media, { recursive: true });
  const photos = process.env.FILM_PHOTOS ?? path.join(ROOT, 'portal', 'public', 'avatars', 'photos');
  for (const key of ['vera', 'nora', 'mia']) {
    PORTRAITS[key] = path.join(media, `${key}.y4m`);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-loop', '1', '-i', path.join(photos, `${CAST[key].personId}.jpg`), '-frames:v', '15', '-r', '15',
      '-vf', 'scale=640:640,crop=640:480:0:50,format=yuv420p', '-f', 'yuv4mpegpipe', PORTRAITS[key]]);
  }
}

// ── The stack: its own mock middleware and portal ──
const answers = (port, host) => new Promise((resolve) => {
  const sock = net.connect({ port, host });
  sock.setTimeout(1000);
  sock.once('connect', () => { sock.destroy(); resolve(true); });
  sock.once('timeout', () => { sock.destroy(); resolve(false); });
  sock.once('error', () => resolve(false));
});
const portFree = async (port) => !(await answers(port, '127.0.0.1')) && !(await answers(port, '::1'));
for (const [port, what] of [[MW_PORT, 'middleware'], [PORTAL_PORT, 'portal']]) {
  if (!(await portFree(port))) { console.error(`port ${port} (${what}) is in use; nothing was started.`); process.exit(2); }
}
function devMockEnv() {
  const script = JSON.parse(fs.readFileSync(path.join(ROOT, 'middleware', 'package.json'), 'utf8')).scripts['dev:mock'];
  const env = {};
  for (const tok of script.split(/\s+/)) { const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(tok); if (!m) break; env[m[1]] = m[2].replace(/^\$\{[A-Z_]+:-(.*)\}$/, '$1'); }
  return env;
}
const started = [];
function start(name, cmd, argv, cwd, env, log) {
  const out = fs.openSync(log, 'w');
  const child = spawn(cmd, argv, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', out, out], detached: true });
  started.push({ name, child });
  fs.writeFileSync(path.join(WORK, `${name}.pid`), String(child.pid));
}
function stopAll() { for (const { child } of started.splice(0)) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } } }
process.on('SIGINT', () => { stopAll(); process.exit(130); });
process.on('SIGTERM', () => { stopAll(); process.exit(143); });
async function waitUp(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const r = await fetch(url); if (r.status < 500) return true; } catch { /* not yet */ } await sleep(1000); }
  return false;
}
/** The social profile's middleware settings (scripts/social-documents.mjs `middlewareEnv`, with this middleware's port). */
function socialEnv() {
  const saved = JSON.parse(fs.readFileSync(need('FILM_SOCIAL_SETTINGS'), 'utf8'));
  const platformPort = process.env.FILM_PLATFORM_PORT || '23001', gatewayPort = process.env.FILM_GATEWAY_PORT || '28080';
  return {
    INSECURE_DEV_MODE: 'true',
    DOCUMENT_GRANT_ISSUER: saved.issuer, DOCUMENT_GRANT_KEY_ID: saved.keyId, DOCUMENT_GRANT_PRIVATE_KEY: saved.privateKey, DOCUMENT_POLICY_SECRET: saved.policySecret,
    DOCUMENT_GATEWAY_PUBLIC_URL: `ws://127.0.0.1:${gatewayPort}`, DOCUMENT_GATEWAY_INTERNAL_URL: `ws://127.0.0.1:${gatewayPort}`,
    DOCUMENT_PLATFORM_INTERNAL_URL: `http://127.0.0.1:${platformPort}`,
    REALTIME_GATEWAY_URL: `http://localhost:${MW_PORT}`, REALTIME_PLATFORM_PUBLIC_URL: `http://localhost:${platformPort}`,
    REALTIME_VIDEO_PUBLIC_URL: process.env.FILM_VIDEO_PUBLIC_URL || 'http://localhost:3901',
    DOCUMENT_COMMENT_IMPORT_TABLE: 'document-comments', DOCUMENT_COMMENT_IMPORT_DYNAMODB_ENDPOINT: 'http://127.0.0.1:8000',
    SOCIAL_CHAT_DYNAMODB_ENDPOINT: 'http://127.0.0.1:8000',
  };
}
/** Live: Milo on the provider's session hearing the media server's taps, with the dead-man preload and the film's scripted decision check. */
function liveEnv() {
  if (!fs.existsSync(path.join(ROOT, 'middleware', '.env'))) { console.error('film --live: middleware/.env (the provider key) is missing'); process.exit(2); }
  const deadman = path.join(ROOT, 'scripts', 'meeting-assistant', 'lib', 'deadman.cjs');
  const preload = path.join(ROOT, 'scripts', 'demo', 'film-scripted-decisions.mjs');
  return {
    MEETING_ASSISTANT_LIVE: '1',
    NODE_OPTIONS: `--require ${deadman} --import ${pathToFileURL(preload).href}`,
    MA_DEADMAN_MS: process.env.FILM_DEADMAN_MS || String(20 * 60_000),
    FILM_DECISION_MODULE: path.join(ROOT, 'middleware', 'src', 'lib', 'meeting-assistant', 'decision-model.ts'),
  };
}
/** Real modes: the media server's taps and caption sink (live Milo hears through them; the scripted one is simply wired the same). */
function mediaEnv() {
  return {
    MEETING_ASSISTANT_MEDIA_URL: process.env.FILM_MEDIA_URL || 'http://127.0.0.1:3901',
    MEETING_ASSISTANT_MEDIA_ADMIN_TOKEN: need('FILM_MEDIA_ADMIN_TOKEN'),
    MEETING_ASSISTANT_SINK_BASE_URL: process.env.FILM_SINK_BASE_URL || `http://127.0.0.1:${MW_PORT}`,
    MEETING_ASSISTANT_SINK_SECRET: need('FILM_SINK_SECRET'),
  };
}
const WORK = path.join(DIR, 'work');
fs.mkdirSync(WORK, { recursive: true });
start('middleware', process.execPath, [path.join(ROOT, 'middleware', 'node_modules', '.bin', 'tsx'), 'src/index.ts'], path.join(ROOT, 'middleware'), {
  ...devMockEnv(), PORT: String(MW_PORT), VOICE_LOG_DIR: path.join(WORK, 'voice-log'), MOCK_PERSIST_PAIRINGS: '0',
  MEETING_ASSISTANT_ENABLED: 'true', MEETING_ASSISTANT_MAX_MINUTES: String(MAX_MINUTES),
  // Milo's turn trace (decide outcome, tool, model, ms per request): the only record of why an ask was refused live.
  MEETING_ASSISTANT_TRACE_FILE: path.join(WORK, 'milo-trace.jsonl'),
  ...(REAL_CALL ? { ...socialEnv(), ...mediaEnv() } : {}),
  ...(LIVE ? liveEnv() : { MOCK_VOICE: '1' }),
}, path.join(WORK, 'middleware.log'));
start('portal', process.execPath, [path.join(ROOT, 'scripts', 'journeys', 'journey-vite.mjs'), '--port', String(PORTAL_PORT)], path.join(ROOT, 'portal'), {
  VITE_GATEWAY_URL: `http://localhost:${MW_PORT}`, API_PROXY_TARGET: `http://127.0.0.1:${MW_PORT}`,
}, path.join(WORK, 'portal.log'));
console.log(`film: middleware :${MW_PORT}, portal :${PORTAL_PORT}`);
const mwUp = await waitUp(`${MIDDLEWARE}/api/health`, 180_000);
// The server reads middleware/.env once at start; a copy made for the take (FILM_ENV_IS_COPY=1) goes as soon as it has.
if (LIVE && process.env.FILM_ENV_IS_COPY === '1') fs.rmSync(path.join(ROOT, 'middleware', '.env'), { force: true });
if (!(mwUp && await waitUp(`${PORTAL}/`, 180_000))) {
  console.error('film: the stack did not come up; see work/middleware.log and work/portal.log');
  stopAll();
  process.exit(2);
}
const req = createRequire(path.join(ROOT, 'portal', 'package.json'));
const playwright = await import(pathToFileURL(req.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

// ── The timeline the compose step reads (the same shape assistant-meeting-film.mjs writes) ──
const timeline = { size: { width: 1440, height: 900 }, cast: {}, videos: {}, scenes: [], speech: [], clicks: [], holds: [], subtitles: true };
for (const [k, c] of Object.entries(CAST)) timeline.cast[k] = { name: c.name, label: c.label };
timeline.cards = {
  open: {
    title: 'Milo around a meeting', eyebrow: 'Observability Platform · the weekly sync with Vera, Nora and Mia',
    text: 'Invited ahead of time, Milo joins the meeting on its own, keeps the running list, catches up whoever arrives late, and leaves minutes the team can turn into work.',
    note: LIVE ? 'A real call through the local media server with the live model as Milo. Fictional people and data; the people\'s voices are synthetic.'
      : REAL_CALL ? 'A real call through the local media server; Milo is the scripted stand-in of the mock world and answers in the call chat as text. Fictional people and data, synthetic voices.'
        : 'Rehearsal on the mock world: the call is stubbed and Milo is the scripted stand-in, answering in the call chat as text. Fictional people and data, synthetic voices.',
  },
  close: {
    title: 'Milo', eyebrow: 'Before, during and after the meeting',
    text: 'Invite it once and it comes when the meeting starts, notes what is decided and who owns what, answers latecomers privately, and leaves minutes that become work.',
    note: LIVE ? 'Recorded live: Milo heard the call and spoke in its own voice.' : 'Milo here is the mock world\'s scripted stand-in: it reads what is said as text and answers in the call chat; it does not speak.',
  },
};
let scene = null;
function beginScene(n, title, caption) { scene = { n, title, caption, shots: [] }; timeline.scenes.push(scene); console.log(`scene ${n}: ${title}`); }
/** Ends the running shot and starts one with these views. `views`: [{ v: video id, crop?: name from the compose step's CROPS }]. */
function cut(layout, views) {
  const now = Date.now();
  const last = scene.shots.at(-1);
  if (last && last.to === null) last.to = now;
  scene.shots.push({ layout, views, from: now, to: null });
}
/** Ends the running shot without starting another: what follows until the next cut is left out. */
function skip() { const last = scene?.shots.at(-1); if (last && last.to === null) last.to = Date.now(); }
function endScene() { skip(); scene = null; }
/** A state shown on purpose (the edit plays it as recorded; other unchanged stretches are sped up). */
function hold(ms = 2000) {
  const d = ms <= 1200 ? ms : Math.min(3000, Math.max(1500, Math.round(ms * 0.6)));
  if (scene) timeline.holds.push([Date.now(), Date.now() + d]);
  return sleep(d);
}
/** Plays what follows faster in the film (a wait where nothing changes); normal() ends it. */
function brisk(factor = 3) { const last = scene.shots.at(-1); cut(last.layout, last.views); scene.shots.at(-1).speed = factor; }
function normal() { const last = scene.shots.at(-1); cut(last.layout, last.views); }
const V = (v, crop) => (crop ? { v, crop } : { v });

const BROWSER_ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
const browser = await chromium.launch({ args: BROWSER_ARGS });
/** Real modes: one Chromium per person, as the fake camera file is per process. */
const ownBrowsers = [];
const RAW = path.join(DIR, 'raw');
fs.rmSync(RAW, { recursive: true, force: true });
let callId = null;
const pageErrors = [];
const notes = [];
const note = (what) => { notes.push(what); console.log(`  note: ${what}`); };

// Real modes: the page's microphone is a WebAudio stream; window.__filmSay(url) plays a clip into it and resolves when it ends
// (interviews-call-film.mjs). The camera stays Chromium's fake device, playing the portrait.
const MIC = () => {
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia) return;
  const original = md.getUserMedia.bind(md);
  let ac = null; let dest = null;
  const ensure = () => { if (!ac) { ac = new AudioContext({ sampleRate: 48000 }); dest = ac.createMediaStreamDestination(); } return dest; };
  md.getUserMedia = async (c) => {
    if (!c?.audio) return original(c);
    const video = c.video ? await original({ video: c.video }) : null;
    const track = ensure().stream.getAudioTracks()[0].clone();
    return new MediaStream([...(video ? video.getVideoTracks() : []), track]);
  };
  window.__filmWarm = async () => {
    const d = ensure();
    await ac.resume();
    const src = ac.createBufferSource();
    src.buffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    src.connect(d);
    await new Promise((resolve) => { src.onended = resolve; src.start(); });
  };
  window.__filmSay = async (url) => {
    const d = ensure();
    await ac.resume();
    const buf = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
    const src = ac.createBufferSource();
    src.buffer = buf;
    src.connect(d);
    return new Promise((resolve) => { src.onended = () => resolve(buf.duration); src.start(); });
  };
};

// ── Live: Milo's voice as Vera's browser receives it, each frame with its arrival time (the compose step places it) ──
const assistantAudioLog = LIVE ? fs.createWriteStream(path.join(DIR, 'assistant-voice.jsonl')) : null;
let assistantFrames = 0;
let lastVoiceAt = 0;
function keepAssistantVoice(page) {
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('assistant-audio')) return;
    let f; try { f = JSON.parse(payload); } catch { return; }
    if (f?.type !== 'assistant-audio' || typeof f.data?.pcm !== 'string') return;
    assistantFrames += 1; lastVoiceAt = Date.now();
    assistantAudioLog.write(`${JSON.stringify({ atMs: Date.now(), runId: f.data.runId, seq: f.data.seq, sampleRate: f.data.sampleRate, last: f.data.last === true, pcm: f.data.pcm })}\n`);
  }));
}

/** A signed-in person with their own recorded browser. Mock: the call's media server stubbed. Real: portrait camera, played microphone. */
async function person(key, nav) {
  const who = CAST[key];
  let b = browser;
  if (REAL_CALL) {
    b = await chromium.launch({ args: [...BROWSER_ARGS, `--use-file-for-fake-video-capture=${PORTRAITS[key]}`] });
    ownBrowsers.push(b);
  }
  const context = await b.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: path.join(RAW, key), size: { width: 1440, height: 900 } },
    ...(REAL_CALL ? { permissions: ['camera', 'microphone'] } : {}) });
  const login = await context.request.post(`${PORTAL}/api/session/login`, { data: { userId: who.userId } });
  must(login.status() === 200, `login ${who.userId}: ${login.status()}`);
  const role = await context.request.post(`${PORTAL}/api/session/role`, { data: { tenant: 'orgiq', role: who.role } });
  must(role.status() === 200, `role ${who.role}: ${role.status()}`);
  if (REAL_CALL) {
    await context.addInitScript(([k]) => localStorage.setItem(k, JSON.stringify({ micOn: true, cameraOn: true, remember: true })), [PRE_JOIN_KEY]);
    await context.addInitScript(MIC);
    await context.route(`${PORTAL}/__film-audio/**`, (route) => route.fulfill({ path: path.join(AUDIO, path.basename(new URL(route.request().url()).pathname)), contentType: 'audio/wav' }));
  } else {
    await context.addInitScript(([k]) => localStorage.setItem(k, JSON.stringify({ micOn: false, cameraOn: false, remember: true })), [PRE_JOIN_KEY]);
    await context.route('**/api/session/realtime-token', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), platformApiUrl: STAND_IN_SFU, videoUrl: null } });
    });
    await context.route(`${STAND_IN_SFU}/**`, (route) => {
      const p = new URL(route.request().url()).pathname;
      return route.fulfill({ json: p.endsWith('/join') ? { participantId: `participant-${who.userId}`, token: null } : p.endsWith('/end') ? { ok: true } : { sessionId: 'film-signalling-only' } });
    });
  }
  const page = await context.newPage();
  timeline.videos[key] = { who: key, startMs: Date.now(), file: null };
  page.on('pageerror', (e) => pageErrors.push(`${key}: ${e.message}`));
  page.on('request', (rq) => { const m = /\/api\/calls\/([^/?]+)\/chat/.exec(new URL(rq.url()).pathname); if (m && !callId) callId = decodeURIComponent(m[1]); });
  if (LIVE && key === 'vera') keepAssistantVoice(page);
  const p = { key, who, video: key, context, page, api: context.request, videoPath: page.video()?.path() };
  if (nav) await page.goto(`${PORTAL}${nav}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return p;
}

// ── Helpers ──
const waitFor = async (fn, ms, what) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) throw new FilmFailure(`${what} never happened`); await sleep(300); }
};
const chatMessages = async (p) => (await (await p.api.get(`${PORTAL}/api/calls/${encodeURIComponent(callId)}/chat?limit=100`)).json()).messages ?? [];
async function devPost(route, body) {
  const res = await fetch(`${MIDDLEWARE}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  must(res.status < 300, `the dev route ${route} answered ${res.status}`);
  return res.json().catch(() => ({}));
}
// The speaker's name goes with the line (without it the dev injector names the speaker by user id, and the catch-up reads "u-vera").
const inject = (who, text) => devPost(`/api/dev/calls/${encodeURIComponent(callId)}/transcript-lines`, { userId: who.userId, speakerName: who.name, text });
const warmMic = (p) => (REAL_CALL ? p.page.evaluate(() => window.__filmWarm?.()).catch((e) => note(`mic warm-up: ${String(e).slice(0, 80)}`)) : Promise.resolve());

/**
 * A person speaks. Mock: the clip's length passes. Real: the clip plays into their microphone. Unless it is talk the detector must
 * not see (`heard: false`), the scripted Milo is handed the line as heard text when it ends; live Milo hears the audio itself.
 */
async function speak(p, id, { heard = true, after = 300 } = {}) {
  const c = CLIPS[id];
  must(c && c.who === p.key, `line ${id} is not ${p.key}'s`);
  const atMs = Date.now();
  timeline.speech.push({ who: p.key, text: c.text, file: c.file, atMs, durMs: c.durMs, heard });
  if (REAL_CALL && c.file && p.inCall) await p.page.evaluate((u) => window.__filmSay(u), `${PORTAL}/__film-audio/${path.basename(c.file)}`);
  else await sleep(c.durMs);
  const left = atMs + c.durMs - Date.now();
  if (left > 0) await sleep(left);
  if (heard && !LIVE) await inject(p.who, c.text);
  await sleep(after);
}
/**
 * Waits for a new Milo chat message matching `re` (kinds: assistant-reply, assistant-notice ...). Live, the words are the model's own
 * and the transcriber may hear a line differently: a miss is noted (with what Milo did post) and the take goes on.
 */
const seenMilo = new Set();
async function miloReply(re, { kind = 'assistant-reply', ms = 20000 } = {}) {
  const find = async () => (await chatMessages(vera)).find((x) => String(x.metadata?.kind ?? '').startsWith(kind) && re.test(String(x.message)) && !seenMilo.has(x.id ?? x.messageId ?? x.message));
  let m;
  try { m = await waitFor(find, LIVE ? ms * 2 : ms, `Milo's ${kind} matching ${re}`); } catch (e) {
    if (!LIVE) throw e;
    const recent = (await chatMessages(vera)).filter((x) => String(x.metadata?.kind ?? '').startsWith('assistant')).slice(-3).map((x) => String(x.message).slice(0, 120));
    note(`live: no ${kind} matching ${re}; Milo's last messages: ${JSON.stringify(recent)}`);
    return null;
  }
  seenMilo.add(m.id ?? m.messageId ?? m.message);
  console.log(`  Milo (${kind}): ${String(m.message).slice(0, 160)}`);
  if (LIVE) {
    // Live Milo says its reply aloud: the next person waits until it has finished (anyone talking over it stops it, a barge-in).
    const seen = Date.now();
    await waitFor(async () => lastVoiceAt >= seen - 3000, 6000, 'Milo starting to speak').catch(() => undefined);
    await waitFor(async () => Date.now() - lastVoiceAt > 1200, 30000, 'Milo finishing its reply').catch(() => undefined);
    await sleep(800);
  } else await sleep(500);
  return String(m.message);
}
/** Shows what is about to be clicked: scroll into view, hover, a ring in the edited video, then the click. */
async function press(p, locator, { lead = 700, click = true } = {}) {
  const el = locator.first();
  await el.waitFor({ state: 'visible', timeout: 30000 });
  await el.scrollIntoViewIfNeeded().catch(() => undefined);
  await el.hover().catch(() => undefined);
  const box = await el.boundingBox();
  if (box) timeline.clicks.push({ video: p.video, atMs: Date.now(), leadMs: lead, box: [box.x, box.y, box.width, box.height].map(Math.round) });
  await sleep(lead);
  if (click) await el.click();
}
async function openChat(p) {
  if (await p.page.getByTestId('huddle-thread').isVisible().catch(() => false)) return;
  await press(p, p.page.getByTestId('shell-call-dock-chat'), { lead: 500 });
  await p.page.getByTestId('huddle-thread').waitFor({ timeout: 20000 });
}
async function scrollChatToEnd(p) {
  await p.page.evaluate(() => {
    const el = document.querySelector('[data-testid="huddle-thread"]');
    if (!el) return;
    const up = []; for (let n = el.parentElement, i = 0; n && i < 3; n = n.parentElement, i += 1) up.push(n);
    for (const n of [el, ...el.querySelectorAll('*'), ...up]) {
      if (n.scrollHeight > n.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) n.scrollTop = n.scrollHeight;
    }
  }).catch(() => undefined);
}
const following = new Set();
const follower = setInterval(() => { for (const p of following) void scrollChatToEnd(p); }, 700);
/** Takes the ring; with no ring, joins from the footer's huddle button. */
async function accept(p) {
  try { await p.page.getByRole('button', { name: 'Accept', exact: true }).click({ timeout: 20000 }); } catch {
    await p.page.getByTestId('shell-footer-context').getByRole('button', { name: 'Huddle' }).click({ timeout: 15000 });
    console.log(`  ${p.key} joined from the footer`);
  }
}
/** The transcription notice, acknowledged if it is shown (Milo cannot hear a person until they do). */
async function acknowledge(p) {
  const ack = p.page.getByTestId('assistant-consent-notice-acknowledge');
  if (await ack.first().isVisible({ timeout: 6000 }).catch(() => false)) await press(p, ack, { lead: 600 });
}
async function goInApp(p, href) {
  await p.page.evaluate((h) => { window.history.pushState({}, '', h); window.dispatchEvent(new PopStateEvent('popstate')); }, href);
}
fs.mkdirSync(path.join(DIR, 'shots'), { recursive: true });
async function shotPng(p, name) { await p.page.screenshot({ path: path.join(DIR, 'shots', `${name}-${p.video}.png`) }).catch(() => undefined); }
const upcomingRow = (p, re) => p.page.getByTestId('iq-upcoming-table').locator('tr').filter({ hasText: re }).first();

// ── Shots for features not on main yet: each runs only with its flag, and never breaks the take (a miss is logged and skipped) ──
async function optionalShot(name, fn) {
  try { await fn(); } catch (e) { console.log(`  ${name}: skipped (${e instanceof FilmFailure ? e.message : e.message?.split('\n')[0]})`); skip(); }
}
/** Scheduling by instruction (/iq/meetings composer): Vera asks for a cutover review, Milo invited; a proposal card; Apply. */
async function shotSchedule() {
  if (has('--skip-schedule')) return;
  await optionalShot('schedule by instruction', async () => {
    // The Upcoming table renders only when Vera has upcoming meetings, so wait for the page's composer instead.
    await goInApp(vera, MEETINGS);
    // The composer is a rich-text editor (no placeholder attribute): its contenteditable inside the command host.
    const box = vera.page.getByTestId('collection-command-host').locator('[contenteditable="true"]').first();
    if (!await box.isVisible({ timeout: 8000 }).catch(() => false)) {
      await vera.page.goto(`${PORTAL}${MEETINGS}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await box.waitFor({ timeout: 30000 });
    }
    await sleep(1200);
    cut('full', [V('vera')]);
    await hold(1200);
    await speak(vera, 'v00', { heard: false, after: 0 });
    await press(vera, box);
    await box.pressSequentially('Schedule a cutover review tomorrow at 2 with Nora and Mia, and invite Milo', { delay: 22 });
    await vera.page.keyboard.press('Enter');
    const card = vera.page.getByTestId('collection-command-proposal').first();
    await card.waitFor({ timeout: 20000 });
    await hold(4500);
    await shotPng(vera, 's01-proposal');
    await press(vera, card.getByRole('button', { name: /^Apply/ }));
    await upcomingRow(vera, /Cutover review/).waitFor({ timeout: 20000 });
    await hold(3500);
    await shotPng(vera, 's01-scheduled');
  });
  // Out of frame: Vera back on the initiative page, where she starts the call.
  await vera.page.goto(`${PORTAL}${INITIATIVE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await vera.page.getByTestId('initiative-header').waitFor({ timeout: 60000 }).catch(() => undefined);
}
/** The call's "Notes so far" pane: the list drawn live (a "New" chip on each item as it arrives). */
const notesPane = (p) => p.page.getByTestId('live-notes').first();
async function hasNotesPane(p) { return !has('--skip-notes-pane') && await notesPane(p).isVisible({ timeout: 3000 }).catch(() => false); }
/** Minutes on the page: "Send to channel" (Milo posts the minutes card in the initiative's conversation). */
async function shotMinutesActions() {
  if (has('--skip-minutes-actions')) return;
  await optionalShot('send to channel', async () => {
    cut('full', [V('nora')]);
    const send = nora.page.getByTestId('meeting-share').first();
    await nora.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
    await press(nora, send);
    await nora.page.getByText(/^Sent to .* channel\./).first().waitFor({ timeout: 20000 });
    await hold(3500);
    await shotPng(nora, 's06-sent');
  });
}
/** "Make a deck" from the meeting (Nora may dispatch agent runs): the deck editor opens with the meeting's slides. */
async function shotMakeDeck() {
  if (has('--skip-deck')) return;
  beginScene(7, 'A deck from the meeting', 'Nora makes a deck from the meeting: a drafted deck opens in Work with the decision, who does what and a Sources slide.');
  await optionalShot('make a deck', async () => {
    await goInApp(nora, `/iq/meetings/${encodeURIComponent(callId)}`);
    const make = nora.page.getByTestId('meeting-make-deck').first();
    await make.waitFor({ timeout: 30000 });
    await sleep(1000);
    cut('full', [V('nora')]);
    await hold(1000);
    await press(nora, make);
    await nora.page.waitForURL(/\/iq\/decks\//, { timeout: 60000 });
    // The editor first says "Reading the slides…": sped through, then the drafted deck held on screen.
    brisk(3);
    await nora.page.getByText(/^Slide \d+ of \d+$/).first().waitFor({ timeout: 30000 }).catch(() => undefined);
    await sleep(1500);
    normal();
    await hold(6000);
    await shotPng(nora, 's07-deck');
  });
  endScene();
}

let vera, nora, mia;
let exitCode = 0;
async function film() {
  const reset = await fetch(`${MIDDLEWARE}/api/__mock/reset`, { method: 'POST' });
  must(reset.status === 200, `mock reset answered ${reset.status}`);
  // Everyone's browser is open from the start, so every recording runs before the shots that show it.
  vera = await person('vera', INITIATIVE);
  nora = await person('nora', MEETINGS);
  mia = await person('mia', MEETINGS);
  await vera.page.getByTestId('initiative-header').waitFor({ timeout: 90000 });
  for (const p of [nora, mia]) await p.page.getByTestId('iq-upcoming-table').waitFor({ timeout: 90000 });
  const me = await (await vera.api.get(`${PORTAL}/api/session/me`)).json();
  must(me.meetingAssistant === true, 'the assistant is not advertised (MEETING_ASSISTANT_ENABLED)');
  await sleep(2000);

  // ── 1. Before the meeting ──
  beginScene(1, 'Before the meeting', 'Nora\'s meetings: Vera invited Milo to the weekly sync ahead of time and pays for it. The cutover review has no Milo yet, so Nora invites it. Vera schedules another meeting by asking for it.');
  cut('full', [V('nora')]);
  await hold(1500);
  await speak(nora, 'n01', { heard: false });
  await hold(1500);
  const auth = upcomingRow(nora, /Auth migration cutover review/);
  await speak(nora, 'n02', { heard: false, after: 0 });
  await press(nora, auth.getByTestId('iq-upcoming-invite'));
  await waitFor(async () => /Nora/.test(await auth.innerText()), 15000, 'Nora as the cutover review\'s payer');
  await hold(1200);
  await speak(nora, 'n03', { heard: false });
  await hold(2500);
  await shotPng(nora, 's01');
  await shotSchedule();
  endScene();

  // Out of frame: the weekly sync starts now, and Nora moves to the initiative page where its call opens.
  await devPost(`/api/dev/meetings/${SCHEDULED}/start-now`);
  await nora.page.goto(`${PORTAL}${INITIATIVE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await nora.page.getByTestId('initiative-header').waitFor({ timeout: 60000 });
  await sleep(1500);

  // ── 2. Milo joins on its own ──
  beginScene(2, 'Milo joins on its own', 'The weekly sync starts. Vera starts the call on the initiative and Nora joins. Nobody invites Milo: it joins by itself and says why in the call chat, and Vera turns its voice on.');
  cut('split', [V('vera'), V('nora')]);
  await hold(1500);
  await press(vera, vera.page.getByTestId('initiative-start-call'));
  await accept(nora);
  for (const p of [vera, nora]) await p.page.getByTestId('shell-call-dock').waitFor({ timeout: 30000 });
  await waitFor(async () => callId, 15000, 'the call id on the wire');
  await openChat(vera); await openChat(nora);
  following.add(vera); following.add(nora);
  for (const p of [vera, nora]) { p.inCall = true; await warmMic(p); }
  await speak(vera, 'v01', { heard: false });
  brisk(3);
  await miloReply(/on its own/, { kind: 'assistant-notice', ms: 40000 });
  normal();
  await hold(1500);
  // Milo's voice is off until someone with the invite right turns it on (the server's per-call switch): Vera, who invited it.
  await press(vera, vera.page.getByTestId('assistant-status-mark'), { lead: 550 });
  await press(vera, vera.page.getByRole('menuitem', { name: "Turn Milo's voice on" }), { lead: 650 });
  await waitFor(async () => (await vera.page.getByTestId('assistant-status-mark').first().getAttribute('data-voice')) === 'true', 15000, 'Milo\'s voice on');
  await hold(1500);
  await speak(nora, 'n04', { heard: false });
  await acknowledge(nora);
  await acknowledge(vera);
  await hold(2000);
  await shotPng(vera, 's02');
  endScene();

  // ── 3. Milo keeps the list ──
  beginScene(3, 'Milo keeps the list', 'Vera and Nora talk. Milo notes the decision and Nora\'s action as it hears them, adds what Vera asks it to note, and reads the actions back when Nora asks.');
  cut('split', [V('vera'), V('nora')]);
  await speak(vera, 'v02', { heard: false });
  await speak(vera, 'v03');
  await speak(nora, 'n05');
  await speak(nora, 'n06', { after: 600 });
  await speak(vera, 'v04', { heard: false });
  await speak(vera, 'v05', { after: 0 });
  await miloReply(/^Noted/);
  await hold(1200);
  if (await hasNotesPane(nora)) { cut('split', [V('vera', 'chat-pane'), V('nora', 'chat-pane')]); await hold(3000); await shotPng(nora, 's03-notes'); }
  cut('split', [V('vera'), V('nora')]);
  await speak(nora, 'n07', { after: 0 });
  await miloReply(/so far/i);
  await hold(2500);
  await shotPng(nora, 's03');
  await speak(vera, 'v06', { heard: false });
  endScene();

  // Out of frame: Mia opens the initiative page, where the call is running.
  await mia.page.goto(`${PORTAL}${INITIATIVE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await mia.page.getByTestId('initiative-header').waitFor({ timeout: 60000 });
  await sleep(1500);

  // ── 4. Mia joins late ──
  beginScene(4, 'Mia joins late', 'Mia arrives after the list has started and asks what she missed. Milo answers her privately: the call only reads that it was answered, and the catch-up is in Mia\'s notifications.');
  cut('full', [V('mia')]);
  await hold(1200);
  await accept(mia);
  await mia.page.getByTestId('shell-call-dock').waitFor({ timeout: 30000 });
  await openChat(mia);
  following.add(mia);
  mia.inCall = true; await warmMic(mia);
  await acknowledge(mia);
  cut('cols3', [V('vera', 'chat-pane'), V('nora', 'chat-pane'), V('mia', 'chat-pane')]);
  await speak(mia, 'm01', { heard: false });
  await speak(mia, 'm02', { after: 0 });
  await miloReply(/Answered privately for Mia/, { kind: 'assistant' });
  await hold(3500);
  await shotPng(vera, 's04a');
  // The private answer shows on Mia's screen as a toast marked "Only you can see this"; the bell keeps it.
  cut('full', [V('mia')]);
  await hold(3500);
  const bell = mia.page.getByTestId('activity-bell-button');
  await press(mia, bell);
  await mia.page.mouse.move(700, 450);
  await hold(4000);
  await speak(mia, 'm03', { heard: false });
  await hold(1500);
  await shotPng(mia, 's04b');
  await mia.page.keyboard.press('Escape').catch(() => undefined);
  endScene();

  // ── 5. Everyone hangs up ──
  beginScene(5, 'The call ends', 'Everyone hangs up. Milo leaves with the call, writes the minutes and posts them in the call chat.');
  cut('cols3', [V('vera', 'chat-pane'), V('nora', 'chat-pane'), V('mia', 'chat-pane')]);
  await speak(vera, 'v07', { heard: false });
  await speak(nora, 'n08', { heard: false });
  // Leave may ask first ("Leave the call? Others stay on."): confirmed when it does.
  for (const p of [mia, nora, vera]) {
    // The initiative's call card has the dock's Leave; a person who joined from the footer may only have the footer's.
    // Close any open popover (Mia's bell) first; several Leave controls may exist (dock, footer, hidden copies): take the first visible one.
    await p.page.keyboard.press('Escape').catch(() => undefined);
    await sleep(300);
    const leave = p.page.getByTestId('call-dock-leave').or(p.page.getByRole('button', { name: /^Leave( the call| huddle)?$/ })).filter({ visible: true });
    if (!await leave.first().isVisible({ timeout: 10000 }).catch(() => false)) {
      await shotPng(p, 's05-noleave');
      const names = await p.page.getByRole('button').evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => e.getAttribute('aria-label') || e.textContent?.trim()).filter(Boolean).slice(0, 80));
      // The last person in the call has no Leave: when everyone else has gone the call ends for them on its own.
      console.log(`  no Leave for ${p.video} (the call already ended for them): ${names.filter((n) => /call|leave/i.test(n)).join(' | ')}`);
      p.inCall = false;
      continue;
    }
    await press(p, leave, { lead: 400 });
    const confirm = p.page.getByTestId('call-dock-leave-confirm-leave');
    if (await confirm.first().isVisible({ timeout: 3000 }).catch(() => false)) await press(p, confirm, { lead: 400 });
    p.inCall = false;
  }
  cut('full', [V('vera')]);
  brisk(3);
  const minutesApi = `${PORTAL}/api/calls/${encodeURIComponent(callId)}/assistant/minutes`;
  const minutes = await waitFor(async () => { const r = await vera.api.get(minutesApi); return r.status() === 200 ? (await r.json())?.summary && r.json() : null; }, 90000, 'the minutes being written');
  console.log(`  minutes: ${String(minutes.callName)}: ${(minutes.decisions ?? []).length} decision(s), ${(minutes.actionItems ?? []).length} action(s)`);
  if (!(await vera.page.getByTestId('assistant-minutes-card').first().isVisible({ timeout: 15000 }).catch(() => false))) note('the minutes card is not on Vera\'s screen after she left');
  await sleep(1500);
  normal();
  await hold(3000);
  await shotPng(vera, 's05');
  endScene();

  // ── 6. The minutes become work ──
  beginScene(6, 'Minutes into work', 'The meeting page has the minutes under the meeting\'s title: the decision, and Nora\'s and Mia\'s actions. Nora turns hers into a Work item.');
  following.clear();
  await goInApp(nora, `/iq/meetings/${encodeURIComponent(callId)}`);
  await nora.page.getByTestId('meeting-page').waitFor({ timeout: 30000 });
  await nora.page.getByTestId('meeting-action-items').first().waitFor({ timeout: 30000 });
  await sleep(1200);
  cut('full', [V('nora')]);
  await hold(2500);
  await speak(nora, 'n09', { heard: false });
  const items = nora.page.getByTestId('meeting-action-items').first();
  await items.evaluate((n) => n.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => undefined);
  await hold(2500);
  await shotPng(nora, 's06a');
  const create = items.locator('[data-testid="meeting-create-work-item"]').first();
  await press(nora, create);
  await hold(3500);
  await shotPng(nora, 's06b');
  await shotMinutesActions();
  skip();
  await goInApp(nora, MEETINGS);
  await nora.page.getByTestId('iq-meetings-table').waitFor({ timeout: 30000 });
  await sleep(1500);
  cut('full', [V('nora')]);
  await hold(2500);
  const mine = nora.page.getByTestId('iq-my-actions-table').first();
  await mine.evaluate((n) => n.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => undefined);
  await speak(nora, 'n10', { heard: false });
  await hold(3500);
  await shotPng(nora, 's06c');
  endScene();
  await shotMakeDeck();
}

try {
  await film();
} catch (e) {
  exitCode = 1;
  console.error(`film: ${e instanceof FilmFailure ? e.message : e.stack}`);
  if (scene) { skip(); console.error(`  (in scene ${scene.n})`); }
} finally {
  clearInterval(follower);
  for (const p of [vera, nora, mia].filter(Boolean)) {
    await p.page.close().catch(() => undefined);
    const closedAt = Date.now();
    await p.context.close().catch(() => undefined);
    const rec = timeline.videos[p.video];
    rec.file = p.videoPath ? path.relative(DIR, await p.videoPath) : null;
    if (!rec.file) continue;
    const firstFrame = Math.round(closedAt - duration(path.join(DIR, rec.file)) * 1000);
    rec.createdMs = rec.startMs;
    if (Number.isFinite(firstFrame) && firstFrame > rec.startMs && firstFrame <= rec.startMs + 10_000) rec.startMs = firstFrame;
  }
  for (const b of ownBrowsers) await b.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  if (assistantAudioLog) await new Promise((r) => assistantAudioLog.end(r));
  stopAll();
}
if (pageErrors.length) console.log(`page errors: ${pageErrors.slice(0, 5).join(' | ')}`);
if (notes.length) fs.writeFileSync(path.join(DIR, 'notes.json'), JSON.stringify(notes, null, 1));
if (LIVE) console.log(`film --live: ${assistantFrames} frames of Milo's voice kept`);
for (const s of timeline.scenes) for (const sh of s.shots) {
  sh.onVideo = Object.fromEntries(sh.views.map(({ v }) => [v, [sh.from - timeline.videos[v].startMs, sh.to - timeline.videos[v].startMs]]));
}
fs.writeFileSync(path.join(DIR, 'timeline.json'), JSON.stringify(timeline, null, 2));
console.log(`film: timeline written (${timeline.scenes.length} scenes, ${timeline.speech.length} spoken lines)`);
if (exitCode || has('--record-only')) process.exit(exitCode);
process.exit(await compose());
