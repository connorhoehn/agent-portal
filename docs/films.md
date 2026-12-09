# Films

Demo films of this app are recorded with a separate repository, the **film kit** (`connorhoehn/film-kit`, private). It holds the film
scripts, the voice setup (Qwen3-TTS preset voices), the compose step and the audio checks. Nothing that records a film lives in this
repository any more: the scripts that were under `scripts/demo` moved there on 9 December 2026.

## Record one

Clone the kit beside this checkout, then:

```
cd ../film-kit
./setup.sh                               # once per machine: ffmpeg, Python environments, the voice model, Chromium
./film doctor                            # what is installed and what is missing
./film record milo-meetings --check      # a mock rehearsal: no call stack, no key, no money
```

The kit finds this checkout in a sibling folder named `agent-portal` or `aws-agentcore`, or where `FILM_APP_ROOT` points. Its README
covers real-call and live takes, voices and the audio checks. Claude Code sessions should do film work in the kit, where the recording
skills are.

## What the kit reads from this repository

- The mock world and its people (`middleware/src/mock`), and the demo sign-in.
- The portraits used as cameras (`portal/public/avatars/photos`).
- The dev server launchers (`middleware`'s `dev:mock` script, `scripts/journeys/journey-vite.mjs`) and the journeys' call helpers.
- Milo's turn trace (`MEETING_ASSISTANT_TRACE_FILE`) and the film hooks under `scripts/meeting-assistant`.
- The `social` compose profile and `scripts/social-documents.mjs`, for real calls.

Changing any of these can break a film. The film is then fixed in the kit.

## What is not built

- A film of a deployed environment. Every film starts its own local middleware and portal and uses the demo sign-in.
- Films of agent runs, paired machines or the microVM runner. They wait for those paths to be driven for real first
  (`docs/microvm-runner-design.md`, section 16).

## Reports of past takes

- [milo-meetings-film-report.md](milo-meetings-film-report.md): Milo around a scheduled meeting, live (8 December 2026).
- [deck-voice-film-report.md](deck-voice-film-report.md) and [deck-tour-film-report.md](deck-tour-film-report.md): the deck builder.
