# Sermon + podcast transcripts

> **Rule: never use AssemblyAI unless explicitly asked.** AssemblyAI
> usage is limited — default to the free local flow below (Vein app;
> whisper.cpp fallback). AssemblyAI is opt-in per request only.

Everything for turning a sermon recording or podcast episode into a
read-along transcript page lives here. `add-transcript.sh` handles both
kinds via `--kind sermon|podcast` (default `sermon`, `--type` is an
alias; `KIND` env works too). Generated pages are unlinked drafts (not
in nav or sitemap); share the direct `/sermons/<slug>` or
`/podcast/<slug>` path. Both archives link a title automatically once
its episode has a transcript (see Manifest below).

## The free local flow (default)

No API keys, no cost. Default transcriber: the **Vein app**
(Cohere Transcribe 2, Neural Engine + GPU) via `transcribe-vein.sh`,
which drives `vein transcribe` and converts the app's
`~/Vein/Originals/<id>.json` word timings to the pipeline formats —
~12 s per 33-min file on this M1 Pro vs ~115 s for whisper.cpp (both
measured 2026-12-27, ~3% word divergence), with consistent sentence
punctuation (whisper intermittently collapses to unpunctuated
lowercase). Needs Vein ≥ 0.2.0 installed in `/Applications`
(`vein update`); each run leaves its recording in the `~/Vein`
library. `transcribe-local.sh` (whisper.cpp, needs
`brew install whisper-cpp`) remains the fallback — outputs are
identical in-file-format, so swapping transcribers is a one-line change
(`run-sermons.py` picks via `TRANSCRIBE_SCRIPT`).

```bash
./scripts/transcripts/transcribe-vein.sh "https://.../sermon.mp3" sermon
# -> sermon.txt + sermon.words.json (+ sermon.vein.json copy of the app's Originals JSON)

./scripts/transcripts/add-transcript.sh --transcript-file sermon.txt \
    --transcript-words sermon.words.json --pause-gap 1.4 \
    --title "Acts 21:1-14" --slug transcript-acts-21-1-14 --pubdate 2026-11-15
```

**Concurrency: one transcription run at a time on this
machine.** M1 Pro, 8 cores / 16GB; parallel runs mostly oversubscribe
threads/memory/GPU/Neural Engine rather than finishing sooner, with
added OOM/flake risk. Both transcribe scripts share one machine-wide
lock (`/tmp/center-church-whisper.lock`, wait-and-reclaim-stale;
disable per-engine with `WHISPER_LOCK=""` / `VEIN_LOCK=""`). Direct
transcriptions that bypass the scripts must take the same lock or
simply not overlap script runs. (2026-12-20's unpunctuated transcript
was *not* caused by concurrency — the same clip reproduced/fixed
under load with only `--prompt` changed — but serializing removes
that confounding variable.)

Podcast episode (same local flow — output defaults to `public/podcast/`):

```bash
./scripts/transcripts/transcribe-vein.sh "https://.../episode.mp3" episode
# -> episode.txt + episode.words.json

./scripts/transcripts/add-transcript.sh --kind podcast --transcript-file episode.txt \
    --transcript-words episode.words.json --pause-gap 1.4 \
    --title "Episode Title" --slug transcript-foj-12 --pubdate 2026-11-15 \
    --guid <episode-guid> --no-push
# -> public/podcast/transcript-foj-12.html (review, then commit/push)
```

Use `--pause-gap 1.4` for local timings (whisper's run wider than
AssemblyAI's; its default is 1.2 — Vein timings are tighter, 1.4
still works well). The Vein app's one-time ~3.7GB model download
happens on its first run; a 40-minute sermon then transcribes in well
under a minute. Whisper's first run downloads a ~1.6GB
model and takes ~2.5 minutes per sermon.

## The paid flow (AssemblyAI — only when explicitly requested)

```bash
export ASSEMBLYAI_API_KEY='...'
./scripts/transcripts/add-transcript.sh --audio-url "https://.../sermon.mp3" \
    --title "Acts 21:1-14" [...]
```

Uses `universal-3-5-pro` with speaker labels and biblical keyterms. Other
useful flags: `--transcript-id` (reuse a completed transcript),
`--transcript-file` (skip transcription with local text), `--no-push`
(write HTML only, print the git commands), `--placeholder` (stub page).

## Files

| File | What it does |
|---|---|
| `add-transcript.sh` | The pipeline: transcript in, HTML page out. Auto-commits the page, this folder's manifest entry, and pushes to main (unless `--no-push`). |
| `transcribe-vein.sh` | **Default transcriber.** Audio URL/file in, `sermon.txt + sermon.words.json` out (drives the Vein app's `vein transcribe`; converts its Originals JSON word/sentence timings). |
| `transcribe-local.sh` | Fallback engine. Audio URL/file in, `sermon.txt + sermon.words.json` out (model download, `whisper-cli --split-on-word`, word timings). |
| `whisper-words.py` | Converts whisper.cpp `--output-json-full` output to the `--transcript-words` format (`[{t, start, end}]` seconds). Stdlib only. |

## What a run produces and touches

- `public/sermons/transcript-<slug>.html` (sermon) or
  `public/podcast/transcript-<slug>.html` (podcast) — the page: header, audio
  player, read-along transcript (timed sentence spans when word timings
  exist, plain paragraphs otherwise).
- `public/transcripts.json` — episode-guid → transcript-path manifest;
  `/sermons` and `/podcast` both link titles from this same manifest. Updated automatically by
  `add-transcript.sh`.
- `public/transcript.css` + `public/readalong.js` — shared
  transcript layer (header + dark mode; sticky mini-player, sentence
  highlight, auto-follow). Bump `?v=` in these files, the transcript
  pages, and the `add-transcript.sh` template together when changing
  them.

## What differs per kind (`--kind podcast`)

- Template: `public/podcast.html` instead of `public/sermons.html`
  (override with `--template`/`TEMPLATE`).
- Output dir: `--slug X` writes `public/podcast/X.html` instead of
  `public/sermons/X.html` (explicit `--output` still wins over everything).
- Back link: `← All podcast episodes` (`/podcast`) instead of
  `← All sermons` (override with `--back-link`/`--back-label`).
- `<title>`: `<Title> — Podcast Transcript — …` instead of `Sermon Transcript`.
- Commit message: `Add podcast transcript: <TITLE>`; share path `/podcast/<slug>`.
- AssemblyAI keyterms: generic list (`Jesus`, `Bible`, `faith`,
  `church`, `Gospel`) instead of the Acts list (`KEYTERMS="a,b,c"` env
  overrides either).
- Speaker/series default to empty for podcast (sermon keeps
  `Rich Richardson` / `Acts`); the meta line already skips empties.

## Conventions

- Slugs: `transcript-<book>-<chapter>-<verses>`, e.g.
  `transcript-acts-20-1-12`. Titles match the feed (`Acts 20:1-12`).
- Stays in dark mode: transcript pages follow the device preference via
  page-inline CSS, except the header/menu which is pinned light.
- Paragraphing breaks on pauses over `PAUSE_GAP` seconds (1.2
  AssemblyAI, 1.4 whisper), with sentence/word-count backstops.
