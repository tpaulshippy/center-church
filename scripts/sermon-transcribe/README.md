# Sermon auto-transcribe (this Mac)

Hourly watcher + resilient backlog driver for Sunday-sermon transcripts.
Free local flow: RSS feed → `ffmpeg` → Vein engine (`transcribe-vein.sh`,
default since 2026-12-27; set `TRANSCRIBE_SCRIPT=./scripts/transcripts/transcribe-local.sh`
for the whisper.cpp fallback) → `add-transcript.sh` → commit + push
(deploys via the GitHub Action).

## Files

| File | Role |
| --- | --- |
| `watch-new.sh` | Refreshes the todo from the live feed, transcribes up to 5 newest missing items. Single-instance `mkdir` lock so hourly ticks can't overlap a slow transcribe. |
| `run-sermons.py` | Driver: newest-first, one commit+push each. Skips guids already in `public/transcripts.json`. Quality gates: silent-audio pre-check (`volumedetect` mean < -60 dB) + hallucination post-check (unique-token share < 5%). |
| `refresh-todo.py` | Rebuilds the todo from the RSS feed (newest first). |
| `run-sermons-loop.sh` | Resilient wrapper for the backlog: 5 attempts, 2-min cooldown, exits 0 only on `ALL DONE`. |

## Runtime state (NOT in git, lives in `~/.cache/sermon-transcribe/`)

`sermon-todo.json`, `sermon-progress.log`, `*.out`/`*.err` logs.

## Install (launchd, this machine only)

The two `~/Library/LaunchAgents/com.centerchurch.sermon-*.plist` job
definitions are machine-local and intentionally not versioned. They point at
these repo scripts:

- `com.centerchurch.sermon-watch` — Sundays noon–8pm hourly + Wed 8pm backup.
- `com.centerchurch.sermon-transcribe` — `KeepAlive` backlog wrapper.

After editing the scripts, reload:

```
launchctl bootout "gui/$(id -u)/com.centerchurch.sermon-watch" 2>/dev/null
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.centerchurch.sermon-watch.plist
launchctl bootout "gui/$(id -u)/com.centerchurch.sermon-transcribe" 2>/dev/null
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.centerchurch.sermon-transcribe.plist
```
