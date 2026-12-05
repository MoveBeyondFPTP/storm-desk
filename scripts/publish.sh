#!/usr/bin/env bash
# Publishes OUT_DIR to the data branch as a single commit with no history, so old runs don't pile up.
# Called after the HRRR step and again after the GFS/ECMWF step.
# Safe to call more than once in a job: later calls amend the same commit.
set -euo pipefail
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
git push -q --force "https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" publish:data
echo "published"
