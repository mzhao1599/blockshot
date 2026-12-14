#!/usr/bin/env bash
# One-command deploy to Cloudflare Pages (after `wrangler login`). Never runs with uncommitted changes.
#   bash tools/deploy.sh
# Builds the release on top of the last deployed dist (kept at $KEPT), creates the Pages project if missing, deploys,
# records the release in tools/releases.json and commits it, prints the live URL. It never pushes.
# Env: WRANGLER (path to wrangler; default below). WRANGLER=echo or DRY_RUN=1 prints the commands and changes nothing
# (no deploy, no commit, kept dist untouched).
set -euo pipefail
APP=blockshot
PROJECT=blockshot-mc
URL=https://blockshot-mc.pages.dev
WRANGLER=${WRANGLER:-/private/tmp/claude-501/s/536313190274/scratchpad/cf/node_modules/.bin/wrangler}
KEPT=$HOME/.claude/orchestrator-state/factory/dist/$APP

die() { echo "deploy: $*" >&2; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
DRY=${DRY_RUN:-}
[ "$(basename "$WRANGLER")" = echo ] && DRY=1
[ -n "$DRY" ] && echo "deploy: DRY RUN, nothing is deployed, committed or kept"

[ -z "$(git status --porcelain)" ] || { git status --short >&2; die "uncommitted changes: commit or discard them first"; }
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "not on branch main"

if [ -z "$DRY" ]; then
  who=$("$WRANGLER" whoami 2>&1 || true)
  if echo "$who" | grep -qi "not authenticated"; then die "not logged in to Cloudflare: run  $WRANGLER login"; fi
fi

NEW=$(mktemp -d "${TMPDIR:-/tmp}/$APP-dist.XXXXXX")
OK=
cleanup() {
  if [ -z "$OK" ] || [ -n "$DRY" ]; then # undo the ledger entry release.mjs wrote
    if git ls-files --error-unmatch tools/releases.json >/dev/null 2>&1; then git checkout -q -- tools/releases.json; else rm -f tools/releases.json; fi
  fi
  [ -z "$DRY" ] || rm -rf "$NEW"
}
trap cleanup EXIT

if [ -d "$KEPT" ]; then cp -R "$KEPT"/. "$NEW"/; echo "deploy: building on top of $KEPT"; else echo "deploy: no earlier dist at $KEPT, building from scratch"; fi
node tools/release.mjs --out "$NEW"
VERSION=$(sed -n "s/.*const VERSION = '\([^']*\)'.*/\1/p" index.html | head -1)

# Project: create it once.
if ! "$WRANGLER" pages project list 2>/dev/null | grep -q "$PROJECT"; then
  "$WRANGLER" pages project create "$PROJECT" --production-branch main
fi
"$WRANGLER" pages deploy "$NEW" --project-name "$PROJECT" --branch main --commit-dirty=true

if [ -z "$DRY" ]; then
  # The deployed folder becomes the base of the next release (older r/<V>/ folders stay).
  mkdir -p "$(dirname "$KEPT")"; rm -rf "$KEPT.old"; [ ! -d "$KEPT" ] || mv "$KEPT" "$KEPT.old"
  mv "$NEW" "$KEPT"; rm -rf "$KEPT.old"
  git add tools/releases.json
  git diff --cached --quiet -- tools/releases.json || git commit -q -m "releases.json: $VERSION deployed to $PROJECT.pages.dev" -- tools/releases.json
else
  echo "deploy: would commit tools/releases.json and keep $NEW as $KEPT"
fi
OK=1
echo "deploy: live at $URL  (version $VERSION)"
