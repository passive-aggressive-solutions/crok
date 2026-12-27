#!/bin/sh
# crok setup tunnel: Cloudflare Tunnel to this box's app on 127.0.0.1:3000.
# Optional path when you do not want to open ports 80/443 (or alongside Caddy).
#
#   crok setup tunnel --token TOKEN [--hostname NAME]
#   crok setup tunnel --token-file PATH [--hostname NAME]
#
# Create the tunnel in Cloudflare Zero Trust > Networks > Tunnels, point a public
# hostname at http://127.0.0.1:3000, then pass the install token here. The token is
# never printed or written under /etc/crok (cloudflared keeps it in its own service
# credentials). With --hostname, BETTER_AUTH_URL is set to https://NAME.
set -eu
ENV=/etc/crok/crok.env
CONF=/etc/crok/tunnel.conf
die() { printf 'crok setup tunnel: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root."

token="" token_file="" hostname=""
while [ $# -gt 0 ]; do
  case "$1" in
    --token) [ $# -ge 2 ] || die "--token needs a value"; token=$2; shift ;;
    --token-file) [ $# -ge 2 ] || die "--token-file needs a path"; token_file=$2; shift ;;
    --hostname) [ $# -ge 2 ] || die "--hostname needs a value"; hostname=$2; shift ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) die "unknown option $1 (try: crok setup tunnel --help)" ;;
  esac
  shift
done

if [ -n "$token_file" ]; then
  [ -f "$token_file" ] || die "token file not found: $token_file"
  token=$(tr -d '\n\r' < "$token_file")
fi
[ -n "$token" ] || die "pass --token or --token-file (from Cloudflare Zero Trust > Tunnels)."
# Token looks like eyJ... — refuse obviously empty / placeholder values.
[ "${#token}" -ge 40 ] || die "tunnel token looks too short; paste the install token from Cloudflare."

if [ -n "$hostname" ]; then
  echo "$hostname" | grep -Eq '^[A-Za-z0-9.-]+$' || die "bad hostname: $hostname"
  echo "$hostname" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' && die "--hostname for a tunnel must be a DNS name, not an IP."
fi

# Install cloudflared from Cloudflare's signed apt repo (same pattern as ops/demo).
if ! command -v cloudflared >/dev/null 2>&1; then
  command -v curl >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -q curl ca-certificates >/dev/null || die "could not install curl."
  install -d -m 755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg \
    || die "could not download Cloudflare apt key."
  [ -r /etc/os-release ] || die "cannot read /etc/os-release."
  . /etc/os-release
  case "${ID}:${VERSION_ID:-}" in
    debian:12) suite=bookworm ;;
    debian:13) suite=trixie ;;
    ubuntu:24.04) suite=noble ;;
    ubuntu:22.04) suite=jammy ;;
    *) suite=bookworm ;; # Cloudflare's package is largely arch-generic; bookworm works on our supported set.
  esac
  printf 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared %s main\n' "$suite" \
    > /etc/apt/sources.list.d/cloudflared.list
  DEBIAN_FRONTEND=noninteractive apt-get update -q >/dev/null \
    || die "apt update failed after adding the Cloudflare repo."
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q cloudflared >/dev/null \
    || die "could not install cloudflared."
fi

# cloudflared service install stores the token in its own credentials and enables the unit.
# Re-running replaces the prior service install.
if [ -d /run/systemd/system ]; then
  # Quiet stdout so the token never appears in logs we control; cloudflared itself may journal.
  cloudflared service install "$token" >/dev/null || die "cloudflared service install failed."
  systemctl enable cloudflared >/dev/null 2>&1 || true
  systemctl restart cloudflared || die "cloudflared failed to start (journalctl -u cloudflared)."
else
  die "systemd is required for crok setup tunnel."
fi

install -d -m 750 -o root -g crok /etc/crok
umask 027
{
  printf '# Written by crok setup tunnel. Token is held by cloudflared, not here.\n'
  printf 'TUNNEL=1\n'
  [ -n "$hostname" ] && printf 'HOSTNAME=%s\n' "$hostname"
} > "$CONF"
chown root:crok "$CONF"; chmod 640 "$CONF"

if [ -n "$hostname" ] && [ -r "$ENV" ]; then
  url="https://$hostname"
  tmp=$(mktemp /etc/crok/.crok.env.XXXXXX)
  grep -v -E '^(BETTER_AUTH_URL|CROK_PUBLIC_URL)=' "$ENV" > "$tmp" || true
  printf 'BETTER_AUTH_URL=%s\nCROK_PUBLIC_URL=%s\n' "$url" "$url" >> "$tmp"
  chown root:crok "$tmp"; chmod 640 "$tmp"; mv "$tmp" "$ENV"
  echo "Tunnel: active. Public URL set to $url (Cloudflare terminates TLS)."
else
  echo "Tunnel: active (cloudflared). Set BETTER_AUTH_URL to your public hostname, or re-run with --hostname."
fi
