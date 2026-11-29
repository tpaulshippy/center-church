#!/usr/bin/env bash
# Resilient wrapper: rerun the sermon driver if it exits without finishing
# (e.g. killed by memory pressure or host restart). Start index is idempotent —
# finished episodes SKIP via the manifest. Max 5 attempts, 2-min cooldown.
# Runs under launchd (com.centerchurch.sermon-transcribe); absolute paths used.
cd /Users/paulshippy/Dev/center-church
export THREADS=4
export OUT_PREFIX=/tmp/sermon-tmp
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
PY=/Users/paulshippy/.pyenv/versions/3.12.4/bin/python3
# Code lives in the repo (versioned); runtime state (todo, logs) stays out of
# git in the cache dir.
SCRIPTS=/Users/paulshippy/Dev/center-church/scripts/sermon-transcribe
CACHE=/Users/paulshippy/.cache/sermon-transcribe
DONE=0
for i in 1 2 3 4 5; do
  "$PY" "$SCRIPTS/run-sermons.py" 0 1000 2>&1 | tail -5
  if grep -q "^ALL DONE" "$CACHE/sermon-progress.log"; then
    echo "WRAPPER: backlog fully transcribed."
    DONE=1
    break
  fi
  echo "WRAPPER: attempt $i ended without ALL DONE; cooling down..."
  sleep 120
done
if [ "$DONE" = 1 ]; then exit 0; else echo "WRAPPER: attempts exhausted, will be restarted."; exit 1; fi
