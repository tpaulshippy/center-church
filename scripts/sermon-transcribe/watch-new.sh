#!/usr/bin/env bash
# Weekly watcher: refresh the todo from the live feed, then transcribe anything
# missing from the manifest (newest first, cap 5). Isolated /tmp files so it
# can't collide with the backlog driver. Scheduled runs exit 0 either way —
# anything still missing is retried at the next run.
# Single-instance guard (hourly schedule can overlap a slow transcribe):
# atomic mkdir fails if another run holds it — just exit 0 and let the
# next tick retry.
LOCKDIR="/tmp/sermon-watch.lock"
if ! mkdir "$LOCKDIR" 2>/dev/null; then
  echo "WATCHER: another run in progress, exiting."
  exit 0
fi
trap 'rmdir "$LOCKDIR"' EXIT
cd /Users/paulshippy/Dev/center-church
export THREADS=4
export OUT_PREFIX=/tmp/sermon-new
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
PY=/Users/paulshippy/.pyenv/versions/3.12.4/bin/python3
SCRIPTS=/Users/paulshippy/Dev/center-church/scripts/sermon-transcribe
"$PY" "$SCRIPTS/refresh-todo.py" || { echo "WATCHER: feed refresh failed, exiting."; exit 0; }
"$PY" "$SCRIPTS/run-sermons.py" 0 5 2>&1 | tail -8
echo "WATCHER: run finished."
