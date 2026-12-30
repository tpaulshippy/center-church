#!/usr/bin/env bash
# Local sermon transcription with the Vein app (free, no API key).
#
#   ./scripts/transcripts/transcribe-vein.sh "https://.../sermon.mp3" [out-prefix]
#   ./scripts/transcripts/transcribe-vein.sh /path/to/sermon.mp3 [out-prefix]
#
# Same interface and outputs as transcribe-local.sh: writes <out>.txt +
# <out>.words.json (the --transcript-words format add-transcript.sh wants),
# plus <out>.vein.json (a copy of the app's Originals JSON, kept for
# debugging). This is the default transcriber for the weekly-sermon
# pipeline (scripts/sermon-transcribe/run-sermons.py); transcribe-local.sh
# (whisper.cpp) remains as the fallback there and for manual runs.
#
# Flow: the app transcribes the file (`vein transcribe`), which also
# writes ~/Vein/Originals/<id>.json with per-word times (since Vein
# 0.2.0); this script waits for it to finish, then converts that JSON
# (sentences[].words[].{text,start,end}) to <out>.txt + <out>.words.json.
# The recording stays in the Vein library (Markdown + Originals,
# searchable in the app); the audio file itself stays in place.
#
# Why Vein: measured 2026-12-27 on this M1 Pro over the nine Praying with
# Paul classes — ~12 s per 33-min file (~160x real-time) vs ~115 s
# whisper-cli, with word divergence between the two engines of ~3% and
# far more consistent sentence punctuation (whisper intermittently
# collapses to unpunctuated lowercase, which is what forced chunked
# re-transcription of weeks 5/7/9). The app reads .m4a directly, unlike
# whisper-cli. (Before 2026-12-29 this drove the standalone engine
# binary built from a repo clone instead; the app path was adopted so
# sermon transcripts get the app's full processing — echo removal,
# second listen on uncertain passages — and its release updates.)
#
# Deps: Vein.app >= 0.2.0 installed in /Applications (word times need
# >= 0.2.0; update in place with `vein update`). The first ever run
# downloads the ~3.7 GB model; this script waits (VEIN_TIMEOUT) for
# that plus the transcription to finish.
#
# Env overrides: VEIN_APP (helper path, default
# /Applications/Vein.app/Contents/Helpers/vein), VEIN_LANGUAGE (en),
# VEIN_TITLE (library title; default: basename of the out prefix),
# VEIN_TIMEOUT (seconds to wait in total, default 3600), VEIN_LOCK.
set -euo pipefail

AUDIO="${1:-}"
OUT="${2:-sermon}"
VEIN_LANGUAGE="${VEIN_LANGUAGE:-en}"
VEIN_APP="${VEIN_APP:-/Applications/Vein.app/Contents/Helpers/vein}"
VEIN_TIMEOUT="${VEIN_TIMEOUT:-3600}"

[ -n "$AUDIO" ] || { echo "Usage: $0 <audio-url-or-file> [out-prefix]" >&2; exit 1; }
[ -x "$VEIN_APP" ] || {
  echo "ERROR: Vein app helper not found at $VEIN_APP." >&2
  echo "Install the current release (https://github.com/AidenGeunGeun/Vein/releases)" >&2
  echo "(or set VEIN_APP=/path/to/vein)." >&2
  exit 1
}

SRC="$AUDIO"
case "$AUDIO" in
  http://*|https://*)
    SRC="${OUT}.mp3"
    if [ ! -f "$SRC" ]; then
      echo "Downloading audio..."
      curl -sSL -o "$SRC" "$AUDIO"
    else
      echo "Reusing audio: $SRC"
    fi
    ;;
esac
[ -f "$SRC" ] || { echo "Not found: $SRC" >&2; exit 1; }
# The helper forwards the path to the app process; always pass absolute.
SRC_ABS="$(cd "$(dirname "$SRC")" && pwd)/$(basename "$SRC")"
TITLE="${VEIN_TITLE:-$(basename "$OUT")}"

# Serialize transcription runs machine-wide, sharing transcribe-local.sh's
# lock so Vein and whisper-cli never run (and contend for GPU/Neural
# Engine) at the same time. Wait for the lock rather than failing;
# reclaim only when the holder PID is gone and the lock is >5s old.
# Set VEIN_LOCK="" to disable.
VEIN_LOCK="${VEIN_LOCK:-/tmp/center-church-whisper.lock}"
if [ -n "$VEIN_LOCK" ]; then
  waited=0
  while ! mkdir "$VEIN_LOCK" 2>/dev/null; do
    holder="$(cat "$VEIN_LOCK/pid" 2>/dev/null || true)"
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
      lock_mtime="$(stat -f %m "$VEIN_LOCK/pid" 2>/dev/null || echo 0)"
      if [ $(( $(date +%s) - lock_mtime )) -gt 5 ]; then
        rm -rf "$VEIN_LOCK"
        continue
      fi
    fi
    [ "$waited" -eq 0 ] && echo "Another transcription run is active; waiting for the lock..."
    waited=1
    sleep 5
  done
  printf '%s\n' "$$" > "$VEIN_LOCK/pid"
  trap 'rm -rf "$VEIN_LOCK"' EXIT
fi

# The app answers with one JSON object (items[0] is our recording);
# exit codes are 0 = done or still going, 1 = failed, 3 = only a person
# can help — so judge by the reply contents, not the exit code, and
# keep polling `vein wait` until it reports done.
reply_field() { # $1 = json key in items[0]
  python3 - "$REPLY" "$1" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print("")
    sys.exit(0)
items = d.get("items") or []
if items:
    print(items[0].get(sys.argv[2], "") or "")
elif d.get("error"):
    print("error")
PY
}

REPLY="${OUT}.vein-reply.json"
ERRF="${OUT}.vein.err"
echo "Transcribing with Vein app ($VEIN_LANGUAGE, title \"$TITLE\")..."
"$VEIN_APP" transcribe "$SRC_ABS" --language "$VEIN_LANGUAGE" --title "$TITLE" --wait 300 >"$REPLY" 2>"$ERRF" || true
[ -s "$ERRF" ] && cat "$ERRF" >&2

START_S="$(date +%s)"
while :; do
  STATE="$(reply_field state)"
  case "$STATE" in
    done) break ;;
    failed|error)
      echo "ERROR: Vein transcription failed:" >&2
      cat "$REPLY" >&2
      exit 1
      ;;
    "")
      echo "ERROR: unparseable reply from Vein:" >&2
      cat "$REPLY" >&2
      [ -s "$ERRF" ] && cat "$ERRF" >&2
      exit 1
      ;;
  esac
  ID="$(reply_field id)"
  if [ -z "$ID" ]; then
    echo "ERROR: Vein reply has no recording id:" >&2
    cat "$REPLY" >&2
    exit 1
  fi
  if [ $(( $(date +%s) - START_S )) -gt "$VEIN_TIMEOUT" ]; then
    echo "ERROR: still \"$STATE\" after ${VEIN_TIMEOUT}s (id $ID); it keeps going in the app — rerun this script to resume waiting." >&2
    exit 1
  fi
  echo "Vein: $STATE — waiting..."
  "$VEIN_APP" wait "$ID" --wait 300 >"$REPLY" 2>"$ERRF" || true
  [ -s "$ERRF" ] && cat "$ERRF" >&2
done

ID="$(reply_field id)"
ORIGINAL="$(reply_field original)"
if [ -z "$ORIGINAL" ] || [ ! -f "$ORIGINAL" ]; then
  ORIGINAL="$HOME/Vein/Originals/$ID.json"
fi
if [ -z "$ID" ] || [ ! -f "$ORIGINAL" ]; then
  echo "ERROR: Vein finished (id ${ID:-?}) but no Originals JSON is available; see reply:" >&2
  cat "$REPLY" >&2
  exit 1
fi
cp "$ORIGINAL" "${OUT}.vein.json"

if [ -n "$VEIN_LOCK" ]; then
  rm -rf "$VEIN_LOCK"
  trap - EXIT
fi

# Originals JSON -> <out>.txt + <out>.words.json in the exact format
# whisper-words.py produces for transcribe-local.sh: text is the words
# joined exactly as recorded (they carry spacing/punctuation), times
# whitespace-split, interpolated across a word's span by character
# share when a word tokenizes to several.
python3 - "${OUT}.vein.json" "${OUT}.txt" "${OUT}.words.json" <<'PY'
import json, re, sys
src, txt_path, words_path = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    d = json.load(open(src))
    assert d["version"] == 1 and isinstance(d["sentences"], list)
    out = []
    for s in d["sentences"]:
        for w in s["words"]:
            toks = w["text"].split()
            if not toks:
                continue
            total = sum(len(t) for t in toks) + (len(toks) - 1)
            pos = 0
            for t in toks:
                a = w["start"] + (w["end"] - w["start"]) * (pos / total if total else 0)
                pos += len(t)
                b = w["start"] + (w["end"] - w["start"]) * (pos / total if total else 1)
                out.append({"t": t, "start": round(a, 3), "end": round(b, 3)})
                pos += 1
except (json.JSONDecodeError, KeyError, TypeError, AssertionError) as ex:
    sys.exit(f"ERROR: cannot parse Vein Originals JSON in {src}: {ex}")
if not out:
    sys.exit("ERROR: Vein returned no words")
text = re.sub(r"\s+", " ", "".join(w["text"] for s in d["sentences"] for w in s["words"])).strip()
with open(txt_path, "w") as f:
    f.write(text + "\n")
json.dump(out, open(words_path, "w"))
print(f"Vein id {d.get('id')}: {len(d['sentences'])} sentences, {len(out)} words")
PY

echo
echo "Next:"
echo "  ./scripts/transcripts/add-transcript.sh --transcript-file ${OUT}.txt \\"
echo "      --transcript-words ${OUT}.words.json --pause-gap 1.4 [other flags]"
