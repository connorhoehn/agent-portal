# "Milo around a meeting" film: report (8 December 2026)

The film follows one scheduled meeting from the meetings page, through a real call, to minutes, a Work item and a deck. It was
recorded on the local `social` stack: a real call through the local media server, each person a headless Chromium whose camera is
a fictional portrait and whose microphone plays that person's local Qwen voice clip. Script `scripts/demo/milo-meetings-film.mjs`,
lines `scripts/demo/milo-meetings-film-lines.json`, compose `scripts/demo/assistant-film-compose.py`. Films live in a film folder
outside the repository.

## Which film to show

- `<film folder>/milo-meetings.mp4`, 2 min 56 s, 1920x1080, one video and one audio stream (mean -22 dB, peak -1.9 dB): the live
  take (take 4). The provider's Milo joins on its own, hears the real call through the media server's taps, notes Mia's action,
  reads the actions back and answers Mia privately, each time in its own voice. This is the film to show.
- `<film folder>/milo-meetings-real-call.mp4`, 2 min 37 s: the same story with the scripted stand-in (chat text, no voice). Kept as
  the fallback.
- `<film folder>/milo-meetings-live-take2.mp4` (every ask refused, no voice) and `milo-meetings-live-takeA.mp4` (take 3: answers
  spoken, the note misheard and the list cut short) are kept for reference.

## Scene by scene (real-call film)

1. Before the meeting (0:00-0:39). Nora's meetings page: the weekly sync already has Milo, paid from Vera's budget; Nora invites
   Milo to the cutover review and the page shows her as its payer. Vera types "Schedule a cutover review tomorrow at 2 with Nora
   and Mia, and invite Milo" into the meetings composer; the proposal card lists the meeting, the invitees and who pays for Milo;
   Apply puts it under Upcoming.
2. Milo joins on its own (0:39-0:56). Vera starts the call on the Observability Platform initiative and Nora joins (live portrait
   cameras). Nobody invites Milo; the call chat reads 'Milo joined "Observability weekly sync" on its own as it started, because
   Vera Green invited it ahead of time.'
3. Milo keeps the list (0:56-1:34). The "Notes so far" pane fills in: the decision, Nora's action (owner and Friday filled in), then
   "Noted as an action." for Vera's "Milo, write down that ...", then "2 actions so far: ..." when Nora asks.
4. Mia joins late (1:34-2:00). Mia joins from the footer and asks "Milo, what did I miss?". The call reads "Answered privately for
   Mia Singh."; Mia's toast ("Only you can see this") and bell hold the catch-up.
5. The call ends (2:00-2:09). Mia and Nora leave; the call ends for Vera as the last person; Milo writes the minutes.
6. Minutes into work (2:09-2:28). The meeting page: summary, the decision, both actions; Nora turns her action into a Work item,
   sends the minutes to the initiative's channel ("Sent to Observability Platform channel." with "Open channel") and finds the item
   under her action items.
7. A deck from the meeting (2:28-2:34, then the closing card). "Make a deck" opens the drafted 8-slide deck in the Work deck editor.

## Live: what Milo did, turn by turn (take 4)

Times are from the end of the person's clip to the first frame of Milo's voice on Vera's call socket. Decide is `gpt-5.4-mini`.

| Asked | Decide (model time) | Milo said | End of request to first audio |
| --- | --- | --- | --- |
| Vera: "Milo, write down that Mia Singh owns the holiday on-call rotation." | `meeting_note` (0.8 s) | "Noted as an action." | 3.0 s |
| Nora: "Milo, what are the actions so far?" | `meeting_list_so_far` (0.7 s) | "2 actions so far: Nora will update the alert routing runbook by Friday; Mia owns the holiday on-call rotation." (6.7 s, said whole) | 3.3 s |
| Mia: "Milo, what did I miss?" | `meeting_catch_up` (0.8 s) | "Answered privately for Mia Singh." (the catch-up is in her toast and bell) | 3.1 s |

One more Decide call answered `stay_silent` (Vera's "And one more for the list."). A whisper pass over the finished mix hears all
three of Milo's replies. The turn trace is `<film folder>/live/work/milo-trace.jsonl`.

## Live: what was wrong, and what changed

- Take 1: Milo never joined. The scheduled join built the inviter's session without its session epoch (`sessionFor` in
  `middleware/src/lib/meeting-assistant/schedule.ts`), so platform-api's lobby check refused the token; fixed before take 2.
- Milo never spoke in take 2 because its voice was never turned on. Speaking aloud is a per-call switch, off by default, that only
  someone with the invite right turns on (`POST /api/meeting-assistant/voice`); a scheduled join leaves it off. The script now has
  Vera turn it on from Milo's menu in scene 2, right after the join notice.
- Take 2's "Milo can't do that from this call." for every ask was not reproduced. Decide called directly with the same policy, tool
  list and instructions as the call (a scratch script, the real model) picked the right meeting tool for all three asks and for
  "what did we decide about the collector?" (`meeting_past_decisions`), in 0.6 to 1.4 s; takes 3 and 4 did the same live. The
  code and the key were the same as in take 2; take 2 ran while the host's load average was around 17, so a Decide request past
  its 4 s timeout is the likeliest cause, but take 2 kept no trace, so that is unproven. Decide's trace line for a failed request
  now carries the HTTP status and the model, so a recurrence names itself.
- Decide filed "Mia owns the rota" as a decision; the `meeting_note` description now says an owned or assigned item is an action.
- Take 3: the transcriber heard "Milo, note that Mia owns the holiday on-call rota" as "Milo not that Maya owns the holiday on core
  router", and the note kept those words. The line is re-voiced as "Milo, write down that Mia Singh owns the holiday on-call
  rotation." (the take kept by hand is the one whisper heard word for word).
- Take 3: Vera's next line talked over Milo's list and stopped it (a barge-in). The script now waits, live, until Milo's voice
  has stopped for 1.2 s before the next person speaks.

## Cost

Estimates (the middleware's spend rows live in its in-memory store and go with it): transcription at 0.017 dollars a minute for
each person Milo hears, Decide at about 5,600 input tokens a call, speech at a few hundred characters.

- Takes 1 and 2: at most 0.25 dollars (take 1 nothing; take 2 about 4 minutes for three people, no speech).
- Direct Decide checks: 9 calls, under 0.01 dollars.
- Take 3 and take 4: about 0.17 dollars each (about 9 person-minutes of listening, 3 to 4 Decide calls, 3 spoken replies).
- In all: about 0.60 dollars.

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

### Bringing the stack up

Nothing in the film script starts the stack. On 8 December it came up like this (Docker had no images, so the gateway and platform-api were built first, from `git archive` contexts with the SSH key passed to the build):

1. `docker compose --profile social up -d social-redis social-dynamodb` (redis on 6379, DynamoDB Local on 8000, its init job creates the tables).
2. `ORGIQ_BFF_PORT=3945 SOCIAL_LVS_ADMIN_TOKEN=<admin token> node scripts/social-documents.mjs up` (gateway on 28080, platform-api on 23001, its lobby authority and document callback on the film's middleware port). The gateway reads "unhealthy" inside the VM; calls do not use it.
3. The media server on the host, from the live-video-streaming checkout, because the audio taps must reach the middleware on 127.0.0.1 and the VM's UDP forwarding is unreliable:

```
NODE_ENV=development PORT=3901 WEB_PORT=23020 HOST=127.0.0.1 \
ADMIN_TOKEN=<admin token> LVS_AUTH_BYPASS=true INSECURE_DEV_MODE=true \
CLUSTER_ENABLED=false CLUSTER_LISTEN_ADDRESS=127.0.0.1 CLUSTER_ANNOUNCE_ADDRESS=127.0.0.1 NODE_ID=sfu-local \
REDIS_URL=redis://127.0.0.1:6379 MEDIASOUP_RTC_PORT=40000 MEDIASOUP_RTC_TCP_PORT=40010 \
MEDIASOUP_ANNOUNCED_IP=127.0.0.1 ENABLE_UDP=true RECORDING_ENABLED=false \
LIVE_CAPTIONS_ORIGIN=http://127.0.0.1:3945 LIVE_CAPTIONS_SHARED_SECRET=<sink secret> \
node src/server.js
```

The cluster addresses and the fixed node id matter: bound to every interface, the media server's cluster refused its own messages, and a restart left the channel owned by a dead node. `<admin token>` and `<sink secret>` are local values of your choosing: the film reads them as `FILM_MEDIA_ADMIN_TOKEN` and `FILM_SINK_SECRET`. To stop: end the media server's process, then `node scripts/social-documents.mjs down`.

Voices: `<mlx-audio venv>/bin/python scripts/demo/interviews-film-voices.py scripts/demo/milo-meetings-film-lines.json <film folder>/voices [--only <ids>]`.

## Fixed for this film

- Script: the scheduling shot types into the command composer's editor (a contenteditable, no placeholder attribute) and no longer
  waits for the Upcoming table, which renders only when there are upcoming meetings.
- Script: Leave takes the first visible control; the last person in the call has no Leave (the call ends for them when the others
  go) and is skipped.
- Script: the deck shot waits for the editor to finish "Reading the slides…" before holding on the deck.
- Product: scheduled Milo signs with the inviter's current session epoch (take 1).
- Product: Decide's trace names a failed request's status; the `meeting_note` description files owned items as actions.
- Script: Vera turns Milo's voice on; live, the next line waits for Milo's spoken reply to end; line v05 re-voiced.

## Seen on screen, not fixed

- "Mia owns the holiday on-call rotation" is noted with no owner ("Nobody named") although Mia Singh is in the meeting: "Noted as
  an action.", not "as an action for Mia".
- Action text keeps "by Friday" while Due also says Friday; the summary reads "Agreed: We decided to ...".
- Deck: the slide footer reads "1 / 9" while the editor says "Slide 1 of 8"; the breadcrumb is "Plan > Initiatives > <meeting>".
- The meetings page's Upcoming table renders as stacked cards (one field per row) at 1440 px wide.
- Mia's private-answer toast covers her name label in the three-column shots; the minutes card is not shown on Vera's screen
  after the call ends for her, so scene 5 shows the chat panes without it.
- The call rings the initiative's experts (Layla, Eli), who never answer; their tiles say "Ringing..." through scene 3.
