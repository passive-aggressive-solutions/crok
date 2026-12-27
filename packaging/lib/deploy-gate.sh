#!/bin/sh
# OpenSSH ForceCommand for the deploy user (crokdeploy).
# Accepts only:
#   status
#   deploy <64 lowercase hex sha256> <base64 armored GPG signature>
# `deploy` reads the .deb from stdin (400 MiB cap), checks the checksum, checks
# the detached signature, requires Debian package name crok, writes
# /var/lib/crok/incoming/crok.deb, then sudo runs deploy-apply.sh with no arguments.
# Any other command exits 2. The command string is never evaluated.
# First install is manual: this gate is for updates of an installed system.
set -eu
INCOMING=/var/lib/crok/incoming
DEB=$INCOMING/crok.deb
# 400 MiB. A larger stdin is refused.
MAX=$((400 * 1024 * 1024))
cmd=${SSH_ORIGINAL_COMMAND:-}

if printf '%s' "$cmd" | grep -Eq '^status$'; then
  exec sudo -n /usr/bin/crok status
fi

if printf '%s' "$cmd" | grep -Eq '^deploy [0-9a-f]{64} [A-Za-z0-9+/=]+$'; then
  sum=$(printf '%s' "$cmd" | awk '{print $2}')
  sig=$(printf '%s' "$cmd" | awk '{print $3}')
  [ -d "$INCOMING" ] && [ -w "$INCOMING" ] || {
    echo "crok deploy-gate: $INCOMING is not writable by this user" >&2
    exit 1
  }
  command -v gpg >/dev/null 2>&1 || { echo "crok deploy-gate: gpg is not installed" >&2; exit 1; }
  command -v gpgv >/dev/null 2>&1 || { echo "crok deploy-gate: gpgv is not installed" >&2; exit 1; }
  command -v dpkg-deb >/dev/null 2>&1 || { echo "crok deploy-gate: dpkg-deb is not installed" >&2; exit 1; }
  pub=/usr/share/crok/crok-release.asc
  [ -r /etc/crok/crok-release.asc ] && pub=/etc/crok/crok-release.asc
  [ -r "$pub" ] || { echo "crok deploy-gate: missing public key ($pub)" >&2; exit 1; }
  umask 077
  tmp=$(mktemp "$INCOMING/.crok.deb.XXXXXX")
  sigfile=$(mktemp)
  kr=$(mktemp)
  cleanup() { rm -f "$sigfile" "$kr"; }
  trap cleanup EXIT
  # Read at most one byte past the cap so an oversized stream is detectable.
  if ! head -c $((MAX + 1)) > "$tmp"; then
    rm -f "$tmp"
    echo "crok deploy-gate: could not read the package from stdin" >&2
    exit 1
  fi
  size=$(wc -c < "$tmp" | tr -d ' ')
  if [ "$size" -gt "$MAX" ]; then
    rm -f "$tmp"
    echo "crok deploy-gate: package is over 400 MB, not installing." >&2
    exit 1
  fi
  if ! printf '%s  %s\n' "$sum" "$tmp" | sha256sum -c --quiet -; then
    rm -f "$tmp"
    echo "crok deploy-gate: SHA-256 mismatch, not installing." >&2
    exit 1
  fi
  if ! printf '%s' "$sig" | base64 -d > "$sigfile"; then
    rm -f "$tmp"
    echo "crok deploy-gate: signature is not valid base64, not installing." >&2
    exit 1
  fi
  if ! gpg --batch --yes --dearmor --output "$kr" "$pub"; then
    rm -f "$tmp"
    echo "crok deploy-gate: could not read the public key, not installing." >&2
    exit 1
  fi
  if ! gpgv --keyring "$kr" "$sigfile" "$tmp"; then
    rm -f "$tmp"
    echo "crok deploy-gate: BAD SIGNATURE, not installing." >&2
    exit 1
  fi
  pkg=$(dpkg-deb -f "$tmp" Package 2>/dev/null || true)
  if [ "$pkg" != crok ]; then
    rm -f "$tmp"
    echo "crok deploy-gate: package name is '${pkg:-unknown}', want crok." >&2
    exit 1
  fi
  mv -f "$tmp" "$DEB"
  chmod 640 "$DEB"
  exec sudo -n /opt/crok/lib/deploy-apply.sh
fi

echo "crok deploy-gate: refused" >&2
exit 2
