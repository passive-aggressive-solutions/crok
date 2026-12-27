#!/usr/bin/env bash
# Installer phase 7: turn built .debs into the static release site served at get.crok.us.com.
#
#   CROK_GPG_KEY_ID=<fingerprint> [CROK_SIGNING_KEY=/secure/crok-release.key] \
#     packaging/release/make-release.sh --site /path/to/site packaging/out/crok_*_amd64.deb packaging/out/crok_*_arm64.deb
#   packaging/release/make-release.sh --site DIR --unsigned DEB...      (lab only: apt will refuse it)
#
# The site directory is kept between releases (old versions stay in the pool) and then
# synced to the host as plain static files. Layout:
#   install.sh                         bootstrap with the release keys pinned (curl … | sudo sh)
#   crok-archive-keyring.gpg           apt signing key (public half only)
#   crok-release.pub                   minisign public key (when CROK_SIGNING_KEY is used)
#   apt/dists/stable/{Release,InRelease,Release.gpg}, apt/dists/stable/main/binary-<arch>/Packages{,.gz}
#   apt/pool/main/c/crok/crok_<ver>_<arch>.deb
#   releases/<ver>/crok_<ver>_<arch>.deb{,.sha256,.minisig}
#   releases/latest/crok_latest_<arch>.deb{,.sha256,.minisig} + VERSION   (what crok update/bootstrap fetch)
#   releases/index.json                release feed: versions, files, sha256, dates
#
# Private keys stay outside the repo and are never printed. Nothing is uploaded by this script.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
site="" unsigned=0 suite=stable debs=()
while [ $# -gt 0 ]; do
  case "$1" in
    --site) site=$2; shift ;;
    --unsigned) unsigned=1 ;;
    --suite) suite=$2; shift ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) debs+=("$1") ;;
  esac
  shift
done
die() { echo "make-release: $*" >&2; exit 1; }
[ -n "$site" ] || die "--site DIR is required"
[ ${#debs[@]} -gt 0 ] || die "no .deb files given"
case "$suite" in stable|testing) ;; *) die "suite must be stable or testing" ;; esac
site=$(mkdir -p "$site" && cd "$site" && pwd)
case "$site/" in "$repo"/*) die "refusing: the site directory must live outside the repo" ;; esac
if [ "$unsigned" = 0 ]; then
  [ -n "${CROK_GPG_KEY_ID:-}" ] || die "set CROK_GPG_KEY_ID (apt signing key), or pass --unsigned for a lab build"
  command -v gpg >/dev/null || die "gpg is not installed"
fi
if [ -n "${CROK_SIGNING_KEY:-}" ]; then
  key=$(readlink -f "$CROK_SIGNING_KEY")
  case "$key" in "$repo"/*) die "refusing: signing key must live outside the repo" ;; esac
  command -v minisign >/dev/null || die "minisign is not installed"
fi
for t in dpkg-deb dpkg-scanpackages sha256sum md5sum gzip; do command -v $t >/dev/null || die "$t is needed"; done

pool="$site/apt/pool/main/c/crok"
mkdir -p "$pool" "$site/releases/latest"
version=""
for deb in "${debs[@]}"; do
  [ -f "$deb" ] || die "no such file: $deb"
  [ "$(dpkg-deb -f "$deb" Package)" = crok ] || die "$deb is not a crok package"
  v=$(dpkg-deb -f "$deb" Version); a=$(dpkg-deb -f "$deb" Architecture)
  case "$a" in amd64|arm64) ;; *) die "$deb: unsupported architecture $a" ;; esac
  [ -z "$version" ] || [ "$version" = "$v" ] || die "all packages in one release must share a version ($version vs $v)"
  version=$v
  name="crok_${v}_${a}.deb"
  if [ -f "$pool/$name" ] && ! cmp -s "$deb" "$pool/$name"; then
    die "$name is already published with different contents; bump the version"
  fi
  install -m 644 "$deb" "$pool/$name"
  vdir="$site/releases/$v"; mkdir -p "$vdir"
  install -m 644 "$deb" "$vdir/$name"
  (cd "$vdir" && sha256sum "$name" > "$name.sha256")
  if [ -n "${CROK_SIGNING_KEY:-}" ]; then
    minisign -S -s "$key" -m "$vdir/$name" -t "crok $name" >/dev/null
  fi
  # latest/ points at this release (copies, so any static host works).
  install -m 644 "$deb" "$site/releases/latest/crok_latest_$a.deb"
  (cd "$site/releases/latest" && sha256sum "crok_latest_$a.deb" > "crok_latest_$a.deb.sha256")
  if [ -n "${CROK_SIGNING_KEY:-}" ]; then
    minisign -S -s "$key" -m "$site/releases/latest/crok_latest_$a.deb" -t "crok $name" >/dev/null
  fi
  echo "added $name"
done
echo "$version" > "$site/releases/latest/VERSION"

# apt index: Packages per architecture, then a signed Release.
dist="$site/apt/dists/$suite"
for a in amd64 arm64; do
  d="$dist/main/binary-$a"; mkdir -p "$d"
  (cd "$site/apt" && dpkg-scanpackages --multiversion --arch "$a" pool/main 2>/dev/null) > "$d/Packages"
  gzip -9nc "$d/Packages" > "$d/Packages.gz"
done
{
  echo "Origin: CROK"
  echo "Label: CROK"
  echo "Suite: $suite"
  echo "Codename: $suite"
  echo "Architectures: amd64 arm64"
  echo "Components: main"
  echo "Description: CROK packages for Debian 12/13 and Ubuntu 24.04"
  echo "Date: $(LC_ALL=C date -uR)"
  echo "Valid-Until: $(LC_ALL=C date -uR -d '+90 days')"
  for h in MD5Sum:md5sum SHA256:sha256sum; do
    echo "${h%%:*}:"
    (cd "$dist" && find main -type f -name 'Packages*' | sort | while read -r f; do
      printf ' %s %s %s\n' "$(${h#*:} "$f" | cut -d' ' -f1)" "$(stat -c%s "$f")" "$f"
    done)
  done
} > "$dist/Release"
rm -f "$dist/InRelease" "$dist/Release.gpg"
if [ "$unsigned" = 0 ]; then
  gpg --batch --yes --local-user "$CROK_GPG_KEY_ID" --clearsign --output "$dist/InRelease" "$dist/Release"
  gpg --batch --yes --local-user "$CROK_GPG_KEY_ID" --armor --detach-sign --output "$dist/Release.gpg" "$dist/Release"
  gpg --batch --export "$CROK_GPG_KEY_ID" > "$site/crok-archive-keyring.gpg"
  fpr=$(gpg --batch --with-colons --fingerprint "$CROK_GPG_KEY_ID" | awk -F: '/^fpr/{print $10; exit}')
else
  echo "WARNING: unsigned repo (lab only); apt needs [trusted=yes] to use it." >&2
  fpr=""
fi
pub=""
if [ -n "${CROK_SIGNING_KEY:-}" ]; then
  pubfile=${CROK_SIGNING_PUB:-${key%.key}.pub}
  [ -f "$pubfile" ] || die "minisign public key not found at $pubfile (set CROK_SIGNING_PUB)"
  install -m 644 "$pubfile" "$site/crok-release.pub"
  pub=$(tail -n1 "$pubfile")
fi

# install.sh = bootstrap with this site's keys pinned.
sed -e "s|^CROK_APT_FINGERPRINT=.*|CROK_APT_FINGERPRINT=\${CROK_APT_FINGERPRINT:-$fpr}|" \
    -e "s|^CROK_PUBKEY=.*|CROK_PUBKEY=\${CROK_PUBKEY:-$pub}|" \
    "$repo/packaging/bootstrap.sh" > "$site/install.sh"
chmod 644 "$site/install.sh"
(cd "$site" && sha256sum install.sh > install.sh.sha256)

# Release feed.
CROK_SITE="$site" node "$here/feed.mjs" "$version" "$suite"
echo "release $version ready in $site (suite $suite). Publish with packaging/release/publish.sh --site $site"
