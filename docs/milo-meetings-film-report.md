# "Milo around a meeting" film: report (8 December 2026)

The film follows one scheduled meeting from the meetings page, through a real call, to minutes, a Work item and a deck. It was
recorded on the local `social` stack: a real call through the local media server, each person a headless Chromium whose camera is
a fictional portrait and whose microphone plays that person's local Qwen voice clip. Script `scripts/demo/milo-meetings-film.mjs`,
lines `scripts/demo/milo-meetings-film-lines.json`, compose `scripts/demo/assistant-film-compose.py`. Films live in a film folder
outside the repository.

## Which film to show

- `<film folder>/milo-meetings-real-call.mp4`, 2 min 37 s, 1920x1080, one video and one audio stream (mean -22 dB, peak -1.9 dB).
  The full story works on screen. Milo here is the scripted stand-in: it gets each line as text, answers in the call chat and does
  not speak. This is the film to show.
- `<film folder>/milo-meetings.mp4`, 2 min 52 s, the live take. The real Milo joined on its own and heard the real call audio:
  the "Notes so far" pane filled in from what it heard, and the minutes were written from it. But every direct question to Milo was
  answered with "Milo can't do that from this call." and Milo never spoke (see "Live: where it stopped").

## Scene by scene (real-call film)

1. Before the meeting (0:00-0:39). Nora's meetings page: the weekly sync already has Milo, paid from Vera's budget; Nora invites
   Milo to the cutover review and the page shows her as its payer. Vera types "Schedule a cutover review tomorrow at 2 with Nora
   and Mia, and invite Milo" into the meetings composer; the proposal card lists the meeting, the invitees and who pays for Milo;
   Apply puts it under Upcoming.
2. Milo joins on its own (0:39-0:56). Vera starts the call on the Observability Platform initiative and Nora joins (live portrait
   cameras). Nobody invites Milo; the call chat reads 'Milo joined "Observability weekly sync" on its own as it started, because
   Vera Green invited it ahead of time.'
3. Milo keeps the list (0:56-1:34). The "Notes so far" pane fills in: the decision, Nora's action (owner and Friday filled in), then
   "Noted as an action." for Vera's "Milo, note that ...", then "2 actions so far: ..." when Nora asks.
4. Mia joins late (1:34-2:00). Mia joins from the footer and asks "Milo, what did I miss?". The call reads "Answered privately for
   Mia Singh."; Mia's toast ("Only you can see this") and bell hold the catch-up.
5. The call ends (2:00-2:09). Mia and Nora leave; the call ends for Vera as the last person; Milo writes the minutes.
6. Minutes into work (2:09-2:28). The meeting page: summary, the decision, both actions; Nora turns her action into a Work item,
   sends the minutes to the initiative's channel ("Sent to Observability Platform channel." with "Open channel") and finds the item
   under her action items.
7. A deck from the meeting (2:28-2:34, then the closing card). "Make a deck" opens the drafted 8-slide deck in the Work deck editor.

## Live: what Milo did, turn by turn (take 2)

- Joined on its own when Vera's call started (scene 2), with the notice above.
- Heard the call through the media server's taps: "Notes so far" showed the decision (heard as "Quick recap on the collector from
  Tuesday: we decided to ship ...") and Nora's runbook action with owner and Friday, each marked New.
- "Milo, note that Mia owns the holiday on-call rota.": "Milo can't do that from this call."
- "Milo, what are the actions so far?": "Milo can't do that from this call."
- "Milo, what did I miss?" (Mia): no private answer; the next message was "Milo leaves in 5 minutes. ..." (its time notice).
- After the call: minutes with 1 decision and 1 action (the scripted take has 2 actions because the noted one is missing live).
- Milo's voice: 0 frames on the call socket, so the film has no Milo audio.

## Live: where it stopped

- Take 1 (stopped by hand in scene 3): Milo never joined. The middleware log repeated "[lobby-access] refused lobby
  'orgiq:initiative:p-observability' for user 'u-vera'". The scheduled join built the inviter's session without its session epoch
  (`sessionFor` in `middleware/src/lib/meeting-assistant/schedule.ts`); after a persona switch the user's epoch is above 0, so the
  token signed for platform-api's lobby check was stale, the media lookup returned nothing and the join retried silently every 10 s.
  Fixed in this branch (the session now carries `user.epoch`); take 2 joined.
- Take 2: every named request went to `cannotHelp` in `middleware/src/lib/meeting-assistant/turn/act.ts`. Decide falls back to
  `cannot_help` when its text-model request fails or times out, when the model answers in free text where free answers are not
  allowed, or when it calls a tool not offered. No trace file was set, so which one is unknown; the script now sets
  `MEETING_ASSISTANT_TRACE_FILE` to `<take>/work/milo-trace.jsonl`, and the next live take's `turn.decide` lines will say. The
  middleware log also repeats "[devbox] could not read runtime capability: The security token included in the request is invalid."
  (stale AWS credentials; probably unrelated to Decide, which uses the text-model provider).
- Whisper hears "holiday on-call rota" in the Qwen clip as "holiday on Core Router"; the live transcriber may mishear it too. If the
  next take still misses that ask after Decide is fixed, re-voice `v05` with "rotation".

## Cost

Take 1: nothing (Milo never started). Take 2: about 4 minutes of listening for three people at the transcription rate
(0.017 dollars a minute), the failed Decide requests and no speech: an estimate of 0.25 dollars at most. The middleware's spend rows
were in its in-memory store and went with it; next time read them before the script stops the middleware. People's voices are
local Qwen clips: no provider spend.

## How to record again

Stack: the `social` profile's platform-api on 23001 with its lobby authority on the film's middleware port 3945, and the media
server run on the host on 3901 (with the live-captions sink origin `http://127.0.0.1:3945`). Export `FILM_SOCIAL_SETTINGS` (the main
checkout's `.scratch/social-documents/settings.json`), `FILM_MEDIA_ADMIN_TOKEN`, `FILM_SINK_SECRET`, `FILM_MEDIA_URL`,
`FILM_SINK_BASE_URL=http://127.0.0.1:3945`, `FILM_PLATFORM_PORT=23001`, `FILM_GATEWAY_PORT=28080`,
`FILM_VIDEO_PUBLIC_URL=http://localhost:3901`. Keep the machine quiet (1-minute load under about 12): under heavy load the media
server answers late and people get 504s.

```
node scripts/demo/milo-meetings-film.mjs --out <film folder> --voices <film folder>/voices --real-call --check
# live (costs money; the key copied for the take only):
cp <main checkout>/middleware/.env middleware/.env
FILM_ENV_IS_COPY=1 node scripts/demo/milo-meetings-film.mjs --out <film folder> --voices <film folder>/voices --live --max-minutes 8 --check
# mock rehearsal, no stack needed:
FILM_MW_PORT=3946 FILM_PORTAL_PORT=5146 node scripts/demo/milo-meetings-film.mjs --out <film folder>/rehearsal --voices <film folder>/voices --check
```

Voices: `<mlx-audio venv>/bin/python scripts/demo/interviews-film-voices.py scripts/demo/milo-meetings-film-lines.json <film folder>/voices [--only <ids>]`.

## Fixed for this film

- Script: the scheduling shot types into the command composer's editor (a contenteditable, no placeholder attribute) and no longer
  waits for the Upcoming table, which renders only when there are upcoming meetings.
- Script: Leave takes the first visible control; the last person in the call has no Leave (the call ends for them when the others
  go) and is skipped.
- Script: the deck shot waits for the editor to finish "Reading the slides…" before holding on the deck.
- Product: scheduled Milo signs with the inviter's current session epoch (above).

## Seen on screen, not fixed

- Live Milo refuses every named request (above).
- "Mia owns the holiday on-call rota" is noted with no owner ("Nobody named") although Mia is in the meeting.
- Action text keeps "by Friday" while Due also says Friday; the summary reads "Agreed: We decided to ...".
- Deck: the slide footer reads "1 / 9" while the editor says "Slide 1 of 8"; the breadcrumb is "Plan > Initiatives > <meeting>".
- The meetings page's Upcoming table renders as stacked cards (one field per row) at 1440 px wide.
- Mia's private-answer toast covers her name label in the three-column shots; the minutes card is not shown on Vera's screen
  after the call ends for her, so scene 5 shows the chat panes without it.
- The call rings the initiative's experts (Layla, Eli), who never answer; their tiles say "Ringing..." through scene 3.
