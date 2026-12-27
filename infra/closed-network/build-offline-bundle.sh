#!/usr/bin/env bash
# Build a closed-network bundle for one CROK commit: npm packages, the built app,
# container images, and local AI models, with a SHA256SUMS file.
#
#   infra/closed-network/build-offline-bundle.sh                       # dry run: print the plan
#   infra/closed-network/build-offline-bundle.sh --apply --out DIR     # build it (on a connected build host)
#
# Options (with --apply):
#   --out DIR          where the bundle goes (required; must be empty or missing)
#   --images FILE      one container image reference per line to save (skopeo, open source)
#   --models DIR       an Ollama models folder to copy (for example /usr/share/ollama/.ollama/models)
#   --verdaccio DIR    a seeded Verdaccio storage folder to include (see seed-verdaccio.sh)
#
# Run it on a machine that is allowed to reach the internet. The bundle is then carried
# to the closed network by hand. Nothing here is run on a server by CI.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
. "$HERE/lib.sh"

APPLY=0; OUT=""; IMAGES=""; MODELS=""; VERDACCIO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --out) OUT=${2:?--out DIR}; shift ;;
    --images) IMAGES=${2:?--images FILE}; shift ;;
    --models) MODELS=${2:?--models DIR}; shift ;;
    --verdaccio) VERDACCIO=${2:?--verdaccio DIR}; shift ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) kit_fail "unknown option $1"; exit 2 ;;
  esac
  shift
done

SHA=$(git -C "$ROOT" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)
kit_log "Closed-network bundle for commit $SHA"
if [ "$APPLY" != 1 ]; then
  kit_log "DRY RUN. Nothing is downloaded or written. Add --apply --out DIR to build."
  kit_plan "npm ci --cache <out>/npm-cache --prefer-offline --ignore-scripts (fills an offline npm cache from package-lock.json)"
  kit_plan "npm run build, then copy .output/ to <out>/app/"
  kit_plan "copy migrations/, scripts/, packaging/ and package*.json to <out>/app-src/"
  kit_plan "skopeo copy docker://<image> oci-archive:<out>/images/<name>.tar for each line of --images"
  kit_plan "copy the Ollama models folder from --models to <out>/models/"
  kit_plan "copy the Verdaccio storage from --verdaccio to <out>/verdaccio-storage/"
  kit_plan "write <out>/MANIFEST.txt and <out>/SHA256SUMS"
  exit 0
fi

[ -n "$OUT" ] || { kit_fail "--out DIR is required with --apply"; exit 2; }
if [ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ]; then kit_fail "$OUT is not empty"; exit 2; fi
mkdir -p "$OUT"/{npm-cache,app,app-src,images,models}
OUT=$(cd "$OUT" && pwd)

kit_log "1/6 npm cache"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
git -C "$ROOT" archive HEAD | tar -x -C "$WORK"
( cd "$WORK" && npm ci --cache "$OUT/npm-cache" --prefer-offline --no-audit --no-fund --ignore-scripts )

kit_log "2/6 build"
( cd "$WORK" && npm rebuild --cache "$OUT/npm-cache" --offline && npx vite build )
cp -a "$WORK/.output/." "$OUT/app/"

kit_log "3/6 sources for migrate and install"
cp -a "$WORK/migrations" "$WORK/scripts" "$WORK/package.json" "$WORK/package-lock.json" "$OUT/app-src/"
if [ -d "$WORK/packaging" ]; then cp -a "$WORK/packaging" "$OUT/app-src/"; fi

kit_log "4/6 images"
if [ -n "$IMAGES" ]; then
  command -v skopeo >/dev/null || { kit_fail "skopeo is not installed (apt install skopeo)"; exit 1; }
  while IFS= read -r ref; do
    ref=${ref%%#*}; ref=$(echo "$ref" | xargs)
    [ -n "$ref" ] || continue
    name=$(echo "$ref" | tr '/:@' '___')
    skopeo copy "docker://$ref" "oci-archive:$OUT/images/$name.tar:$ref"
  done < "$IMAGES"
fi

kit_log "5/6 models and npm mirror"
if [ -n "$MODELS" ]; then cp -a "$MODELS/." "$OUT/models/"; fi
if [ -n "$VERDACCIO" ]; then
  mkdir -p "$OUT/verdaccio-storage"
  cp -a "$VERDACCIO/." "$OUT/verdaccio-storage/"
  cp "$HERE/verdaccio/config.yaml" "$OUT/verdaccio-config.yaml"
fi

kit_log "6/6 manifest"
{
  echo "commit $SHA"
  echo "built $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "node $(node -v)"
  echo "npm $(npm -v)"
  du -sh "$OUT"/* 2>/dev/null
} > "$OUT/MANIFEST.txt"
( cd "$OUT" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )
kit_log "Bundle ready: $OUT (verify with: cd $OUT && sha256sum -c SHA256SUMS)"
