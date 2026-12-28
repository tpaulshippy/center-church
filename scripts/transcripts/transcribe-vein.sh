#!/usr/bin/env bash
# Local sermon transcription with the Vein engine (free, no API key).
#
#   ./scripts/transcripts/transcribe-vein.sh "https://.../sermon.mp3" [out-prefix]
#   ./scripts/transcripts/transcribe-vein.sh /path/to/sermon.mp3 [out-prefix]
#
# Same interface and outputs as transcribe-local.sh: writes <out>.txt +
# <out>.words.json (the --transcript-words format add-transcript.sh wants),
# plus <out>.vein.json (the engine's raw --timing line, kept for debugging).
# This is the default engine for the weekly-sermon pipeline
# (scripts/sermon-transcribe/run-sermons.py); transcribe-local.sh
# (whisper.cpp) remains as the fallback there and for manual runs.
#
# Why Vein: measured 2026-12-27 on this M1 Pro over the nine Praying with
# Paul classes — ~12 s per 33-min file (~160x real-time, Neural Engine
# encoder layers from the Vein app's own tuning) vs ~115 s whisper-cli,
# with word divergence between the two engines of ~3% and far more
# consistent sentence punctuation (whisper intermittently collapses to
# unpunctuated lowercase, which is what forced chunked re-transcription
# of weeks 5/7/9). The engine reads .m4a directly, unlike whisper-cli.
#
# Deps: bash, curl, python3 (stdlib only), and the Vein standalone engine:
#   git clone https://github.com/AidenGeunGeun/Vein ~/Dev/vein-fork
#   cd ~/Dev/vein-fork && make vein
# (needs the Blood toolchain version pinned in its workspace.blood)
# plus a vein.metallib beside the engine binary — copied from
# /Applications/Vein.app automatically when missing (or build one with
# `xcodebuild -downloadComponent MetalToolchain` + `make`). The engine
# reuses the model the Vein app downloaded to
# ~/Library/Application Support/Vein/model; open the Vein app once if it
# is not there. First ever engine run on a Mac pays ~1 min of Neural
# Engine warm-up; later runs start in ~1 s.
#
# Env overrides: VEIN_ENGINE, VEIN_MODEL, VEIN_NEURAL, VEIN_LAYERS
# (default: layers from the app tuning in
# ~/Library/Application Support/Vein/tuning.json, else 0 = GPU alone),
# VEIN_LANGUAGE (en), VEIN_MODE (clean; or verbatim), VEIN_LOCK.
set -euo pipefail

AUDIO="${1:-}"
OUT="${2:-sermon}"
VEIN_LANGUAGE="${VEIN_LANGUAGE:-en}"
VEIN_MODE="${VEIN_MODE:-clean}"
ENGINE="${VEIN_ENGINE:-$HOME/Dev/vein-fork/build/vein}"
APP_METALLIB="/Applications/Vein.app/Contents/Resources/vein.metallib"

[ -n "$AUDIO" ] || { echo "Usage: $0 <audio-url-or-file> [out-prefix]" >&2; exit 1; }
[ -x "$ENGINE" ] || {
  echo "ERROR: Vein engine not found at $ENGINE. Build it:" >&2
  echo "  git clone https://github.com/AidenGeunGeun/Vein ~/Dev/vein-fork" >&2
  echo "  cd ~/Dev/vein-fork && make vein" >&2
  echo "(or set VEIN_ENGINE=/path/to/vein)" >&2
  exit 1
}
ENGINE_DIR="$(dirname "$ENGINE")"
if [ ! -f "$ENGINE_DIR/vein.metallib" ]; then
  if [ -f "$APP_METALLIB" ]; then
    cp "$APP_METALLIB" "$ENGINE_DIR/vein.metallib"
    echo "Copied vein.metallib from the Vein app beside the engine."
  else
    echo "ERROR: no vein.metallib beside $ENGINE and none in the Vein app." >&2
    echo "Install MetalToolchain (xcodebuild -downloadComponent MetalToolchain)" >&2
    echo "then run 'make' in the vein-fork clone to build build/vein.metallib." >&2
    exit 1
  fi
fi
MODEL_DIR="${VEIN_MODEL:-$HOME/Library/Application Support/Vein/model}"
[ -f "$MODEL_DIR/weights.bin" ] || {
  echo "ERROR: Vein model not found at $MODEL_DIR. Open the Vein app once" >&2
  echo "so it downloads the model, or set VEIN_MODEL=/path/to/model." >&2
  exit 1
}

# Neural Engine layers: the Vein app tunes them per Mac and stores the
# result in tuning.json; reuse that number so engine-only runs are as
# fast as app runs. Fall back to GPU alone (0) if no tuning is found.
VEIN_LAYERS="${VEIN_LAYERS:-}"
if [ -z "$VEIN_LAYERS" ]; then
  VEIN_LAYERS="$(python3 - "$HOME/Library/Application Support/Vein/tuning.json" <<'PY'
import json, sys
def find_layers(o):
    if isinstance(o, dict):
        if isinstance(o.get("layers"), int) and "slots" in o:
            return o["layers"]
        for v in o.values():
            r = find_layers(v)
            if r is not None:
                return r
    elif isinstance(o, list):
        for v in o:
            r = find_layers(v)
            if r is not None:
                return r
    return None
try:
    print(find_layers(json.load(open(sys.argv[1]))) or 0)
except Exception:
    print(0)
PY
)"
fi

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

# Serialize transcription engine runs machine-wide, sharing
# transcribe-local.sh's lock so Vein and whisper-cli never run (and
# contend for GPU/Neural Engine) at the same time. Wait for the lock
# rather than failing; reclaim only when the holder PID is gone and the
# lock is >5s old. Set VEIN_LOCK="" to disable.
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

echo "Transcribing (Vein engine, $VEIN_LANGUAGE, $VEIN_MODE, layers=$VEIN_LAYERS)..."
ENGINE_ARGS=(transcribe "$SRC" --language "$VEIN_LANGUAGE" --mode "$VEIN_MODE" --layers "$VEIN_LAYERS" --timing)
[ -n "${VEIN_MODEL:-}" ] && ENGINE_ARGS+=(--model "$VEIN_MODEL")
[ -n "${VEIN_NEURAL:-}" ] && ENGINE_ARGS+=(--neural "$VEIN_NEURAL")
if ! "$ENGINE" "${ENGINE_ARGS[@]}" > "${OUT}.vein.json" 2> "${OUT}.vein.err"; then
  echo "ERROR: Vein engine failed:" >&2
  tail -20 "${OUT}.vein.err" >&2
  exit 1
fi
if [ -s "${OUT}.vein.err" ]; then cat "${OUT}.vein.err" >&2; fi

if [ -n "$VEIN_LOCK" ]; then
  rm -rf "$VEIN_LOCK"
  trap - EXIT
fi

# Engine --timing line -> <out>.txt + <out>.words.json in the exact
# format whisper-words.py produces for transcribe-local.sh: word texts
# whitespace-split (engine words may in principle carry several), times
# interpolated across the word's span by character share.
python3 - "${OUT}.vein.json" "${OUT}.txt" "${OUT}.words.json" <<'PY'
import json, sys
src, txt_path, words_path = sys.argv[1], sys.argv[2], sys.argv[3]
line = next((l for l in open(src) if l.strip()), "")
try:
    d = json.loads(line)
    words, out = d["words"], []
    for w in words:
        toks = w["text"].split()
        if not toks:
            continue
        total = sum(len(t) for t in toks) + (len(toks) - 1)
        pos = 0
        for t in toks:
            s = w["start"] + (w["end"] - w["start"]) * (pos / total if total else 0)
            pos += len(t)
            e = w["start"] + (w["end"] - w["start"]) * (pos / total if total else 1)
            out.append({"t": t, "start": round(s, 3), "end": round(e, 3)})
            pos += 1
except (json.JSONDecodeError, KeyError, TypeError) as ex:
    sys.exit(f"ERROR: cannot parse engine timing JSON in {src}: {ex}")
if not out:
    sys.exit("ERROR: engine returned no words")
with open(txt_path, "w") as f:
    f.write(d["text"] + "\n")
json.dump(out, open(words_path, "w"))
PY

echo
echo "Next:"
echo "  ./scripts/transcripts/add-transcript.sh --transcript-file ${OUT}.txt \\"
echo "      --transcript-words ${OUT}.words.json --pause-gap 1.4 [other flags]"
