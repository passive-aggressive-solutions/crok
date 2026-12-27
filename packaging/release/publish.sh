#!/usr/bin/env bash
# Installer phase 7: copy the release site to the static host behind get.crok.us.com.
#
#   packaging/release/publish.sh --site DIR --to user@host:/srv/get.crok.us.com [--dry-run]   (rsync)
#   packaging/release/publish.sh --site DIR --to rclone:r2:get-crok [--dry-run]                (rclone remote, e.g. Cloudflare R2)
#
# Checks the site first (signed Release, checksums, install.sh present). Uploads pool/ and
# releases/<ver>/ before the indexes and latest/ so clients never see an index pointing at
# a missing file. Never deletes published packages.
set -euo pipefail
site="" to="" dry=""
while [ $# -gt 0 ]; do
  case "$1" in
    --site) site=$2; shift ;;
    --to) to=$2; shift ;;
    --dry-run) dry=1 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac; shift
done
die() { echo "publish: $*" >&2; exit 1; }
[ -d "$site" ] && [ -n "$to" ] || die "usage: publish.sh --site DIR --to DEST [--dry-run]"
dist="$site/apt/dists/stable"
[ -f "$site/install.sh" ] || die "no install.sh in $site (run make-release.sh)"
[ -f "$dist/InRelease" ] || die "apt repo is unsigned; refusing to publish"
[ -s "$site/crok-archive-keyring.gpg" ] || die "missing crok-archive-keyring.gpg"
(cd "$site/releases/latest" && sha256sum -c --quiet ./*.sha256) || die "latest/ checksums do not match"
for d in "$site"/releases/*/; do [ "$(basename "$d")" = latest ] && continue; (cd "$d" && sha256sum -c --quiet ./*.sha256) || die "bad checksum in $d"; done
tmpg=$(mktemp -d); trap 'rm -rf "$tmpg"' EXIT
GNUPGHOME=$tmpg gpg --batch --quiet --import "$site/crok-archive-keyring.gpg" 2>/dev/null
GNUPGHOME=$tmpg gpg --batch --quiet --verify "$dist/InRelease" 2>/dev/null || die "InRelease signature does not verify with crok-archive-keyring.gpg"
if [ "${to#rclone:}" != "$to" ]; then
  dest=${to#rclone:}
  command -v rclone >/dev/null || die "rclone is needed for $to"
  put() { rclone copy ${dry:+--dry-run} "$1" "$dest/$2"; }
else
  dest=$to
  command -v rsync >/dev/null || die "rsync is needed for $to"
  put() { rsync -a --mkpath ${dry:+--dry-run} "$1" "$dest/$2"; }
fi
# Files first, indexes and latest/ last, so an index never points at a missing file.
put "$site/apt/pool/" apt/pool/
for d in "$site"/releases/*/; do v=$(basename "$d"); [ "$v" = latest ] || put "$d" "releases/$v/"; done
put "$site/apt/dists/" apt/dists/
put "$site/releases/latest/" releases/latest/
put "$site/releases/index.json" releases/
for f in install.sh install.sh.sha256 crok-archive-keyring.gpg crok-release.pub; do
  [ -f "$site/$f" ] && put "$site/$f" ""
done
echo "published $(cat "$site/releases/latest/VERSION") to $to${dry:+ (dry run)}"
