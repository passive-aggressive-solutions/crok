#!/usr/bin/env bash
# Sign a built .deb with a detached signature (scaffold for phase 7 signed releases).
#
#   CROK_SIGNING_KEY=/secure/path/crok-release.key packaging/sign-deb.sh out/crok_*.deb      (minisign)
#   CROK_GPG_KEY_ID=<fingerprint> packaging/sign-deb.sh out/crok_*.deb                       (gpg)
#
# The private key never lives in this repo: the script refuses a key path inside the repo
# and never prints key material. Writes <deb>.minisig or <deb>.asc plus <deb>.sha256.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
deb=${1:?usage: sign-deb.sh path/to/crok.deb}
[ -f "$deb" ] || { echo "no such file: $deb" >&2; exit 1; }
(cd "$(dirname "$deb")" && sha256sum "$(basename "$deb")" > "$(basename "$deb").sha256")
if [ -n "${CROK_SIGNING_KEY:-}" ]; then
  key=$(readlink -f "$CROK_SIGNING_KEY")
  case "$key" in "$repo"/*) echo "refusing: signing key must live outside the repo" >&2; exit 1 ;; esac
  command -v minisign >/dev/null || { echo "minisign is not installed" >&2; exit 1; }
  minisign -S -s "$key" -m "$deb" -t "crok $(basename "$deb")"
  echo "signed: $deb.minisig"
elif [ -n "${CROK_GPG_KEY_ID:-}" ]; then
  gpg --batch --yes --local-user "$CROK_GPG_KEY_ID" --armor --detach-sign --output "$deb.asc" "$deb"
  echo "signed: $deb.asc"
else
  echo "unsigned: set CROK_SIGNING_KEY (minisign) or CROK_GPG_KEY_ID (gpg). Wrote $deb.sha256 only." >&2
  exit 3
fi
