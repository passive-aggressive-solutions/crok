#!/usr/bin/env bash
# Seed a local Verdaccio npm mirror (open source, MIT) with every package in package-lock.json.
#
#   infra/closed-network/seed-verdaccio.sh                          # dry run: print the plan
#   infra/closed-network/seed-verdaccio.sh --apply --storage DIR    # seed (on a connected build host)
#
# With --apply it starts Verdaccio on 127.0.0.1:4873 with the npmjs uplink switched on
# (verdaccio/config.seed.yaml), runs npm ci through it so every tarball lands in DIR, then
# stops it. On the closed network, run Verdaccio with verdaccio/config.yaml (no uplink).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
. "$HERE/lib.sh"

APPLY=0; STORAGE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --storage) STORAGE=${2:?--storage DIR}; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) kit_fail "unknown option $1"; exit 2 ;;
  esac
  shift
done

if [ "$APPLY" != 1 ]; then
  kit_log "DRY RUN. Nothing is started, downloaded, or written. Add --apply --storage DIR to seed."
  kit_plan "npx verdaccio@6 --config infra/closed-network/verdaccio/config.seed.yaml --listen 127.0.0.1:4873 (storage DIR)"
  kit_plan "npm ci --registry http://127.0.0.1:4873/ --ignore-scripts in a scratch copy of this commit"
  kit_plan "stop Verdaccio; DIR now holds every tarball the lockfile needs"
  exit 0
fi
[ -n "$STORAGE" ] || { kit_fail "--storage DIR is required with --apply"; exit 2; }
mkdir -p "$STORAGE"
STORAGE=$(cd "$STORAGE" && pwd)
CONF=$(mktemp)
WORK=$(mktemp -d)
sed "s#__STORAGE__#$STORAGE#" "$HERE/verdaccio/config.seed.yaml" > "$CONF"
npx --yes verdaccio@6 --config "$CONF" --listen 127.0.0.1:4873 &
PID=$!
trap 'kill $PID 2>/dev/null || true; rm -f "$CONF"; rm -rf "$WORK"' EXIT
for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:4873/-/ping >/dev/null 2>&1 && break; sleep 1; done
git -C "$ROOT" archive HEAD | tar -x -C "$WORK"
( cd "$WORK" && npm ci --registry http://127.0.0.1:4873/ --ignore-scripts --no-audit --no-fund --cache "$WORK/.npm" )
kit_log "Seeded $STORAGE"
