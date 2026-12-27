#!/bin/sh
# CROK one-command install for a clean Debian 12/13 or Ubuntu 24.04 server.
#
#   curl -fsSL https://get.crok.us.com/install.sh | sudo sh            (signed apt repo, then crok)
#   sudo sh bootstrap.sh --deb ./crok_0.1.0_amd64.deb                  (local package)
#   sudo CROK_DEB_URL=https://.../crok_X_amd64.deb sh bootstrap.sh
#   Options: --hostname NAME (HTTPS name; default: this machine's IP)  --no-proxy  --no-db
#            --tls internal|acme|file   --email ADDR   --cert PATH --key PATH
#            --pg-version N (default 16, from apt.postgresql.org; falls back to the distro version)
#            --tunnel-token TOKEN | --tunnel-token-file PATH  (optional Cloudflare Tunnel)
#            --apt (use the signed apt repo)  --no-apt (download the .deb instead)
#            --demo (throwaway demo: sample data, email-link sign-in, nightly reset)
#
# Verifies the package's SHA-256 (and its minisign signature when a release public key is
# configured) before installing it with apt, which pulls in the dependencies.
set -eu

# Release site (installer phase 7): packaging/release/make-release.sh builds it, install.sh is
# this file with the two keys below pinned.
SITE=${CROK_SITE_URL:-https://get.crok.us.com}
RELEASE_BASE=${CROK_RELEASE_BASE:-$SITE/releases/latest}
# apt signing key fingerprint (public). Set = install from the signed apt repo by default.
CROK_APT_FINGERPRINT=${CROK_APT_FINGERPRINT:-}
# Release public key (minisign, public half only); empty = sha256 only for .deb downloads.
CROK_PUBKEY=${CROK_PUBKEY:-}

deb_file="" use_apt="" hostname="" do_proxy=1 do_db=1
tls="" email="" cert="" key="" tunnel_token="" tunnel_token_file="" demo=0
while [ $# -gt 0 ]; do
  case "$1" in
    --deb) deb_file=$2; shift ;;
    --hostname) hostname=$2; shift ;;
    --no-proxy) do_proxy=0 ;;
    --no-db) do_db=0 ;;
    --apt) use_apt=1 ;;
    --no-apt) use_apt=0 ;;
    --demo) demo=1 ;;
    --pg-version) CROK_PG_VERSION=$2; export CROK_PG_VERSION; shift ;;
    --tls) tls=$2; shift ;;
    --email) email=$2; shift ;;
    --cert) cert=$2; shift ;;
    --key) key=$2; shift ;;
    --tunnel-token) tunnel_token=$2; shift ;;
    --tunnel-token-file) tunnel_token_file=$2; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'crok install: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run as root (sudo)."
[ -r /etc/os-release ] || die "cannot read /etc/os-release."
. /etc/os-release
case "${ID}:${VERSION_ID:-}" in
  debian:12|debian:13|ubuntu:24.04) ;;
  *) die "unsupported OS ${PRETTY_NAME:-$ID}. Supported: Debian 12/13, Ubuntu 24.04." ;;
esac
arch=$(dpkg --print-architecture)
case "$arch" in amd64|arm64) ;; *) die "unsupported architecture $arch." ;; esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [ -z "$use_apt" ]; then
  use_apt=0
  [ -z "$deb_file" ] && [ -z "${CROK_DEB_URL:-}" ] && [ -n "$CROK_APT_FINGERPRINT" ] && use_apt=1
fi
[ "$use_apt" = 1 ] && [ -n "$deb_file" ] && die "--apt and --deb cannot be combined."

# Signed apt repo: fetch the keyring, check its fingerprint, pin it with signed-by.
add_apt_repo() {
  [ -n "$CROK_APT_FINGERPRINT" ] || die "--apt needs CROK_APT_FINGERPRINT (use install.sh from $SITE)."
  command -v curl >/dev/null && command -v gpg >/dev/null || { apt-get update -q && apt-get install -y -q curl ca-certificates gnupg; }
  curl -fsSL "$SITE/crok-archive-keyring.gpg" -o "$work/keyring.gpg" || die "could not download the apt key."
  got=$(gpg --batch --with-colons --show-keys "$work/keyring.gpg" 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')
  want_fpr=$(printf '%s' "$CROK_APT_FINGERPRINT" | tr -d ' ' | tr a-f A-F)
  [ "$got" = "$want_fpr" ] || die "apt key fingerprint mismatch (got ${got:-none}), not trusting it."
  install -d -m 755 /usr/share/keyrings
  install -m 644 "$work/keyring.gpg" /usr/share/keyrings/crok-archive-keyring.gpg
  cat > /etc/apt/sources.list.d/crok.sources <<SRC
Types: deb
URIs: $SITE/apt
Suites: ${CROK_APT_SUITE:-stable}
Components: main
Architectures: $arch
Signed-By: /usr/share/keyrings/crok-archive-keyring.gpg
SRC
  say "Signed CROK apt repo added (key $want_fpr)."
}

want=""
if [ "$use_apt" = 1 ]; then
  add_apt_repo
elif [ -z "$deb_file" ]; then
  command -v curl >/dev/null || { apt-get update -q && apt-get install -y -q curl ca-certificates; }
  url=${CROK_DEB_URL:-$RELEASE_BASE/crok_latest_$arch.deb}
  say "Downloading $url"
  curl -fsSL "$url" -o "$work/crok.deb" || die "download failed."
  curl -fsSL "$url.sha256" -o "$work/crok.deb.sha256" || die "missing $url.sha256."
  want=$(cut -d' ' -f1 "$work/crok.deb.sha256")
  if [ -n "$CROK_PUBKEY" ]; then
    command -v minisign >/dev/null || apt-get install -y -q minisign
    curl -fsSL "$url.minisig" -o "$work/crok.deb.minisig" || die "missing signature."
    minisign -Vm "$work/crok.deb" -P "$CROK_PUBKEY" -x "$work/crok.deb.minisig" >/dev/null || die "bad signature."
    say "Signature verified."
  fi
  deb_file="$work/crok.deb"
else
  [ -f "$deb_file" ] || die "no such file: $deb_file"
  deb_file=$(readlink -f "$deb_file")
  want=${CROK_DEB_SHA256:-}
fi
if [ -n "$want" ]; then
  echo "$want  $deb_file" | sha256sum -c --quiet - || die "SHA-256 mismatch."
  say "Checksum verified."
fi

say "Installing CROK"
export DEBIAN_FRONTEND=noninteractive
# A UTF-8 locale so a freshly created PostgreSQL cluster is UTF8, not SQL_ASCII.
export LANG=C.UTF-8 LC_ALL=C.UTF-8
apt-get update -q
if [ "$use_apt" = 1 ]; then
  # apt checks InRelease against the pinned key and each package against its hash.
  apt-get install -y -q crok
else
  cp "$deb_file" "$work/crok-install.deb"
  chmod 644 "$work/crok-install.deb"; chmod 755 "$work"
  apt-get install -y -q "$work/crok-install.deb"
fi

if [ "$do_db" = 1 ]; then
  say "Setting up PostgreSQL ${CROK_PG_VERSION:-16} (role and database crok, UTF8)"
  sh /opt/crok/lib/setup-db.sh || die "database setup failed."
fi
if [ "$do_proxy" = 1 ]; then
  say "Setting up HTTPS on 443 (Caddy)"
  set --
  [ -n "$hostname" ] && set -- "$@" --hostname "$hostname"
  [ -n "$tls" ] && set -- "$@" --tls "$tls"
  [ -n "$email" ] && set -- "$@" --email "$email"
  [ -n "$cert" ] && set -- "$@" --cert "$cert"
  [ -n "$key" ] && set -- "$@" --key "$key"
  sh /opt/crok/lib/setup-proxy.sh "$@" || die "HTTPS setup failed."
fi
if [ -n "$tunnel_token" ] || [ -n "$tunnel_token_file" ]; then
  say "Setting up Cloudflare Tunnel"
  set --
  [ -n "$tunnel_token" ] && set -- "$@" --token "$tunnel_token"
  [ -n "$tunnel_token_file" ] && set -- "$@" --token-file "$tunnel_token_file"
  [ -n "$hostname" ] && set -- "$@" --hostname "$hostname"
  sh /opt/crok/lib/setup-tunnel.sh "$@" || die "tunnel setup failed."
fi
[ "$demo" = 1 ] && [ "$do_db" = 0 ] && die "--demo needs the local database (drop --no-db)."
if [ "$demo" = 1 ]; then
  say "Demo mode: sample company, email-link sign-in, nightly reset"
  set --
  [ -n "$hostname" ] && set -- "$@" --hostname "$hostname"
  sh /opt/crok/lib/setup-demo.sh "$@" || die "demo setup failed."
elif [ -d /run/systemd/system ]; then
  say "Starting CROK (applies migrations)"
  systemctl restart crok || die "crok failed to start (journalctl -u crok)."
fi

say "Done. Version: $(cat /opt/crok/VERSION)"
if [ "$demo" = 1 ]; then
  cat <<'MSG'
Demo is up. Visitors request a one-time sign-in link on /login (30 min, demo role only).
  Read links (console mail):   journalctl -u crok | grep 'magic link'
  Email them instead:          set DEMO_MAIL_TRANSPORT=smtp + DEMO_SMTP_* in /etc/crok/crok.env, sudo crok restart
  Reset now:                   sudo crok setup demo --reset     (nightly at 03:30 America/New_York)
  Check it:                    sudo crok status
MSG
  exit 0
fi
cat <<'MSG'
Next:
  1. Open the setup interview:  sudo crok setup interview
     (prints a one-time /setup?token=… link: owner → company → system mail → done)
     Headless alternative:      sudo crok admin create-owner --email <email> --confirm <email>
  2. Check it:                  sudo crok status
  Backups run nightly to /var/lib/crok/backups; take one now with: sudo crok backup
  HTTPS: sudo crok setup proxy --hostname example.com --tls acme --email you@example.com
  Or bring your own cert: --tls file --cert /path/fullchain.pem --key /path/privkey.pem
  Optional tunnel:       sudo crok setup tunnel --token-file /root/tunnel.token --hostname example.com
MSG
