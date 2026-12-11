#!/usr/bin/env bash
# Publishes OUT_DIR to the data branch as a single commit with no history, so old runs don't pile up.
# Called after the HRRR step and again after the GFS/ECMWF step.
# Safe to call more than once in a job: later calls amend the same commit.
set -euo pipefail
: "${GH_TOKEN:?GH_TOKEN is not set; publish.sh cannot push}"
cd "$1"
[ -e .git ] || git init -q
git config user.name "Storm Desk radar"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
if git rev-parse -q --verify refs/heads/publish >/dev/null; then
  git add -A
  git commit -q --amend -m "Radar layers $(date -u +%Y-%m-%dT%H:%MZ)"
else
  git checkout -q --orphan publish
  git add -A
  git commit -q -m "Radar layers $(date -u +%Y-%m-%dT%H:%MZ)"
fi
# GitHub sometimes rejects a push with a server-side error; try a few times before giving up.
for attempt in 1 2 3 4; do
  if git push -q --force "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" publish:data; then
    echo "published"
    exit 0
  fi
  echo "push failed (attempt ${attempt}); retrying in $((attempt * 20)) s"
  sleep $((attempt * 20))
done
echo "could not publish after 4 attempts"
exit 1
