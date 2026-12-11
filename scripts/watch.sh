#!/usr/bin/env bash
# Keeps the radar and detail layers fresh for about 5 hours: every 15 minutes it builds whatever is
# new and publishes it. The workflow then starts its own next run, because GitHub's timer only
# fires a couple of times a day for most public repos. Usage: watch.sh OUT_DIR MINUTES
set -u
OUT="$1"; MINUTES="${2:-270}"
START=$(date +%s); END=$((START + MINUTES * 60))
cd "$(dirname "$0")/.."

changed() { grep -q '^changed=true' "$1" 2>/dev/null; }

cycle=0
while :; do
  cycle=$((cycle + 1))
  echo "::group::Cycle ${cycle} at $(date -u +%H:%MZ)"
  any=0
  # Each step has a time cap so a slow round can't push the job past GitHub's 6-hour limit.
  for step in "15m hrrr_radar.py OUT" "20m colorado_fields.py OUT hrrr ecmwf" "25m global_radar.py OUT gfs ecmwf"; do
    f=$(mktemp)
    set -- ${step//OUT/$OUT}; cap="$1"; shift
    GITHUB_OUTPUT="$f" timeout "$cap" python3 "scripts/$1" "${@:2}" || echo "step failed or timed out: $*"
    if changed "$f"; then
      any=1
      bash scripts/publish.sh "$OUT" || echo "publish failed; the next cycle will try again"
    fi
    rm -f "$f"
  done
  [ "$any" = 1 ] || echo "nothing new"
  echo "::endgroup::"
  now=$(date +%s)
  # Next check at the next quarter hour (+6 min, when NOAA has usually posted new files).
  next=$(( (now / 900 + 1) * 900 + 360 ))
  [ $((next - now)) -gt 900 ] && next=$((next - 900))
  if [ "$next" -ge "$END" ]; then echo "watch window over after ${cycle} cycles"; break; fi
  sleep $((next - now))
done
