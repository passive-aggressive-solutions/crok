#!/usr/bin/env bash
# Build the crok .deb (Nitro node-server build + bundled Node 22 runtime).
#
#   packaging/build-deb.sh [--skip-build] [--arch amd64|arm64] [--out DIR]
#
# Runs on any Debian/Ubuntu box with node 22, npm, curl, xz and dpkg-deb.
# It only builds into packaging/out (gitignored). It does not touch production.
set -euo pipefail
umask 022

# A public or static path inside the built package must be world-readable.
# Files need other-read. Directories need other-read and other-execute.
# BEGIN refuse_private_public_files
refuse_private_public_files() {
  local listing=$1
  local bad
  bad=$(printf '%s\n' "$listing" | awk '
    NF < 6 { next }
    {
      mode = $1
      path = $NF
      if (path !~ /(^|\/)\.output\/(public|static)(\/|$)/) next
      if (substr(mode, 8, 1) != "r") { print path; next }
      if (substr(mode, 1, 1) == "d" && substr(mode, 10, 1) != "x") print path
    }
  ')
  if [ -n "$bad" ]; then
    printf '%s\n' "refusing: packaged public/static file is not world-readable" >&2
    printf '%s\n' "$bad" >&2
    return 1
  fi
}
# END refuse_private_public_files

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
NODE_VERSION=${CROK_NODE_VERSION:-22.20.0}
arch=amd64 out="$here/out" skip_build=0
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-build) skip_build=1 ;;
    --arch) arch=$2; shift ;;
    --out) out=$2; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
case "$arch" in amd64) narch=x64 ;; arm64) narch=arm64 ;; *) echo "arch must be amd64 or arm64" >&2; exit 2 ;; esac

# Timestamp so two builds on the same day compare newer. +g<sha> is only a tie-break.
version=${CROK_VERSION:-0.1.0~$(date -u +%Y%m%d%H%M%S)+g$(git -C "$repo" rev-parse --short HEAD)}
cache=${CROK_CACHE_DIR:-$HOME/.cache/crok-packaging}
stage="$out/stage-$arch"
mkdir -p "$out" "$cache"

# The shop build host is Node 22.14. Fail here, before Vite loads its config.
node "$repo/scripts/check-node.mjs"

# 1. App: Nitro node-server output (.output/server/index.mjs bundles its own deps).
# Stamp the git SHA before Vite so the server bundle reports this commit.
if [ "$skip_build" = 0 ]; then
  (cd "$repo" && CROK_VERSION="$version" node scripts/write-build-info.mjs)
  (cd "$repo" && PATH="$repo/node_modules/.bin:$PATH" NITRO_PRESET=node-server node scripts/with-app-env.mjs vite build)
fi
[ -f "$repo/.output/server/index.mjs" ] || { echo "missing .output/server/index.mjs (node-server build)" >&2; exit 1; }
grep -q 'vercel' "$repo/.output/nitro.json" 2>/dev/null && { echo ".output used a hosted preset; rebuild with NITRO_PRESET=node-server" >&2; exit 1; }
node "$repo/scripts/server-output-resolve.mjs" "$repo/.output/server"

# 2. Node runtime: official tarball, verified against nodejs.org SHASUMS256.
tarball="node-v$NODE_VERSION-linux-$narch.tar.xz"
if [ ! -f "$cache/$tarball" ]; then
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$tarball" -o "$cache/$tarball.part"
  mv "$cache/$tarball.part" "$cache/$tarball"
fi
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$cache/SHASUMS256-$NODE_VERSION.txt"
(cd "$cache" && grep " $tarball\$" "SHASUMS256-$NODE_VERSION.txt" | sha256sum -c --quiet -)

# 3. Stage the file tree.
rm -rf "$stage"
app="$stage/opt/crok/app"
mkdir -p "$app/scripts" "$stage/opt/crok/node" "$stage/opt/crok/bin" "$stage/usr/lib/systemd/system" \
  "$stage/usr/share/crok" "$stage/usr/share/doc/crok" "$stage/DEBIAN"
cp -a "$repo/.output" "$app/.output"
cp -a "$repo/migrations" "$app/migrations"
# In-app help. helperCorpus reads docs/*.md from the working directory
# (/opt/crok/app). The Builder page also inlines this file at build time.
mkdir -p "$app/docs"
install -m 644 "$repo/docs/estimate-builder-walkthrough.md" "$app/docs/estimate-builder-walkthrough.md"
install -m 644 "$repo/docs/manufacturing.md" "$app/docs/manufacturing.md"
install -m 644 "$repo/docs/manufacturing-permissions.md" "$app/docs/manufacturing-permissions.md"
install -m 644 "$repo/docs/manufacturing-helper.md" "$app/docs/manufacturing-helper.md"
# The node-server bundle loads PGLite's wasm/data next to its chunk; Nitro does not copy them.
# (Embedded fallback only when DATABASE_URL is unset, e.g. bootstrap --no-db.)
for f in pglite.data pglite.wasm initdb.wasm; do
  cp "$repo/node_modules/@electric-sql/pglite/dist/$f" "$app/.output/server/_libs/"
done
cp "$repo"/scripts/{migrate.mjs,migration-plan.mjs,app-role-migration.mjs,db-owner-url.mjs,app-role-doctor.mjs,rls-baseline.mjs,db-ca.mjs,db-encoding.mjs,db-pool.mjs,crok-admin.mjs,crok-admin-core.mjs,crok-admin-owner.mjs,crok-admin-guest-members.mjs,crok-developers.mjs,crok-developers-core.mjs,crok-dbcheck.mjs,crok-setup-interview.mjs,crok-setup-interview-core.mjs,crok-setup-status.mjs,crok-modules-db.mjs,crok-mail-test.mjs,crok-doctor.mjs,clamd-instream.mjs,clamd-instream.cjs,scan-gateway.mjs,config-registry.mjs,volume-coverage.mjs,volume-coverage-core.mjs,crok-worker.mjs,job-tasks.mjs,seed-sample.mjs,seed-sample-core.mjs,sample-adopt.mjs,sample-seed-gate.mjs,sample-replace.mjs,sample-estimate-defaults.mjs,sample-offices.mjs,shop-seat.mjs,deploy-record.mjs,deploy-record-core.mjs,deploy-approval-check.mjs,deploy-approval-core.mjs,restore-arm.mjs,office-health.mjs,windows-signin.mjs,math-doctor.mjs,backfill-line-hours.mjs} "$app/scripts/"
# crok-worker imports these with node --experimental-strip-types. Not the whole app source.
mkdir -p "$app/src/lib"
cp "$repo"/src/lib/{jobs-core.ts,system-mail-core.ts,system-mail-secret.ts,ollama.ts,lab-gpu-core.ts,ai-chat-core.ts,grok-owner.ts,demo-ai-caps.ts,ai-cite.ts,ai-guard.ts,ai-speed.ts,ai-limit.ts,ai-lock.ts,shutdown.ts,gpu-fairness.ts,document-shop.ts,receipt-rules.ts,long-job.ts,ai-vision-check.ts,module-files.ts,module-gate.ts,module-status.ts,modules.ts,install-ops.ts,job-feed-core.ts,job-feed-jsonld.ts,job-feed-sync.ts,recruit-core.ts,catalog-line-hours.ts,catalog-line-hours-load.ts,catalog-editor.ts,line-hours-core.ts,contract-review-core.ts,part-price-sources.ts,parts-labor.ts,member-cost.ts,money.ts,hour-types-core.ts,sections.ts,hour-labor-core.ts,management-core.ts,test-shop.ts,test-shop-core.ts,active-sessions-core.ts,patch-notice-core.ts,guest-membership-core.ts,guest-membership-rules.ts,credential-password.ts,estimate-number-core.ts,setup-interview-core.ts} "$app/src/lib/"
mkdir -p "$app/src/lib/auth"
cp "$repo"/src/lib/auth/{reset-core.ts,invite-core.ts} "$app/src/lib/auth/"
# Demo (phase 8): reset/seed scripts and the pure guard module they share with the app.
mkdir -p "$app/scripts/demo" "$app/src/lib/demo"
cp "$repo"/scripts/demo/{reset,seed}.mjs "$app/scripts/demo/"
cp "$repo/src/lib/demo/demo-core.ts" "$app/src/lib/demo/"
cp "$repo/src/lib/client-ip.ts" "$app/src/lib/"
# The worker refuses demo-company mail before SMTP. Only the pure rule is copied.
mkdir -p "$app/src/lib/industry-demo"
cp "$repo/src/lib/industry-demo/core.ts" "$app/src/lib/industry-demo/"
# Packed modules.ts imports Manufacturing Manager levels from here.
# The worker sweep imports the notice modules. Mail stays in job-tasks.mjs.
mkdir -p "$app/src/lib/manufacturing"
cp "$repo"/src/lib/manufacturing/{roles.ts,notify.ts,notify-core.ts} "$app/src/lib/manufacturing/"
chmod 644 "$app"/scripts/demo/*.mjs "$app/src/lib/demo/demo-core.ts" "$app/src/lib/industry-demo/core.ts" "$app"/src/lib/manufacturing/*.ts
pgver=$(node -p "require('$repo/node_modules/pg/package.json').version")
gwver=$(node -p "require('$repo/node_modules/graphile-worker/package.json').version")
nmver=$(node -p "require('$repo/node_modules/nodemailer/package.json').version")
printf '{"name":"crok-server","private":true,"type":"module","dependencies":{"pg":"%s","graphile-worker":"%s","nodemailer":"%s"}}\n' "$pgver" "$gwver" "$nmver" > "$app/package.json"
(cd "$app" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null && rm -f package-lock.json)
tar -xJf "$cache/$tarball" -C "$stage/opt/crok/node" --strip-components=1 \
  --exclude='*/include' --exclude='*/share' --exclude='*/lib/node_modules' \
  --exclude='*/bin/npm' --exclude='*/bin/npx' --exclude='*/bin/corepack'
install -m 755 "$here"/bin/crok "$here"/bin/crok-node "$stage/opt/crok/bin/"
install -d "$stage/opt/crok/lib"
install -m 755 "$here"/lib/setup-db.sh "$here"/lib/setup-app-role.sh "$here"/lib/migrate-pre.sh "$here"/lib/db-tune.sh "$here"/lib/setup-proxy.sh "$here"/lib/setup-tunnel.sh "$here"/lib/backup.sh "$here"/lib/backup-request.sh "$here"/lib/modules.sh "$here"/lib/update.sh "$here"/lib/setup-demo.sh "$here"/lib/deploy-apply.sh "$here"/lib/deploy-gate.sh "$stage/opt/crok/lib/"
install -m 644 "$here"/lib/restore-rls.awk "$stage/opt/crok/lib/"
install -m 644 "$here"/lib/pgpass-from-url.mjs "$here"/lib/load-env.sh "$here"/lib/env-secrets.sh "$stage/opt/crok/lib/"
install -m 644 "$here/crok-release.asc" "$stage/usr/share/crok/crok-release.asc"
install -d "$stage/opt/crok/modules"
install -m 644 "$here"/modules/manifest "$here"/modules/turnserver.conf.in "$stage/opt/crok/modules/"
install -m 644 "$here"/systemd/crok.service "$here"/systemd/crok-backup.service "$here"/systemd/crok-backup.timer \
  "$here"/systemd/crok-backup-request.service "$here"/systemd/crok-backup-request.path \
  "$here"/systemd/crok-cron@.service "$here"/systemd/crok-cron-*.timer \
  "$here"/systemd/crok-demo-reset.service "$here"/systemd/crok-demo-reset.timer \
  "$here"/systemd/crok-worker.service "$stage/usr/lib/systemd/system/"
install -m 644 "$here/crok.env.template" "$stage/usr/share/crok/"
chmod 644 "$app"/scripts/*.mjs
install -d "$stage/usr/share/lintian/overrides"
install -m 644 "$here/debian/lintian-overrides" "$stage/usr/share/lintian/overrides/crok"
echo "$version" > "$stage/opt/crok/VERSION"
if [ -f "$repo/src/lib/build-info.generated.json" ]; then
  install -m 644 "$repo/src/lib/build-info.generated.json" "$stage/opt/crok/build-info.json"
  node --input-type=module -e "import { readFileSync, writeFileSync } from 'node:fs'; const j = JSON.parse(readFileSync(process.argv[1], 'utf8')); writeFileSync(process.argv[2], (j.sha || 'unknown') + '\n');" \
    "$repo/src/lib/build-info.generated.json" "$stage/opt/crok/SHA"
else
  printf '%s\n' unknown > "$stage/opt/crok/SHA"
fi
cat > "$stage/usr/share/doc/crok/copyright" <<COPY
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: crok
Files: *
Copyright: 2026 CROK
License: proprietary
 All rights reserved.
Files: opt/crok/node/*
Copyright: Node.js contributors
License: MIT
 See /opt/crok/node/LICENSE.
COPY
printf 'crok (%s) stable; urgency=medium\n\n  * Build from git %s.\n\n -- CROK <passive-aggressive-solutions@users.noreply.github.com>  %s\n' \
  "$version" "$(git -C "$repo" rev-parse --short HEAD)" "$(date -uR)" | gzip -9n > "$stage/usr/share/doc/crok/changelog.gz"
install -m 755 "$here"/debian/{postinst,prerm,postrm} "$stage/DEBIAN/"
size=$(du -sk --exclude=DEBIAN "$stage" | cut -f1)
sed -e "s/@VERSION@/$version/" -e "s/@ARCH@/$arch/" -e "s/@SIZE@/$size/" "$here/debian/control.in" > "$stage/DEBIAN/control"

# Never ship anything that looks like a key or a filled-in env file.
if find "$stage" \( -name '*.key' -o -name '*.pem' -o -name '.env' -o -name '.env.*' -o -name '*.minisign' \) -not -path '*/node_modules/*' | grep -q .; then
  echo "refusing: key or env file in the package tree" >&2; exit 1
fi

deb="$out/crok_${version}_${arch}.deb"
dpkg-deb --root-owner-group -Zxz --build "$stage" "$deb" >/dev/null
if ! refuse_private_public_files "$(dpkg-deb -c "$deb")"; then
  rm -f "$deb"
  exit 1
fi
echo "$deb"
