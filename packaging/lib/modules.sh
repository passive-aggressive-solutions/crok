#!/bin/sh
# crok module: optional module services (installer phase 5).
#
#   crok module list                 every module with services, wanted vs installed state
#   crok module enable ID [--yes]    apt-install the module's packages, configure, start its units
#   crok module disable ID           stop and disable its units (packages and data stay)
#   crok module sync [--apply]       compare with Company Modules (live/beta = on); --apply acts on it
#
# The manifest is /opt/crok/modules/manifest. State lives in /etc/crok/modules.conf (ID=on|off).
# Secrets (TURN) are generated on the box and written only to root-readable files; never printed.
set -eu
ROOT=${CROK_ROOT:-}
MANIFEST=${CROK_MODULE_MANIFEST:-$ROOT/opt/crok/modules/manifest}
STATE=$ROOT/etc/crok/modules.conf
ENV=$ROOT/etc/crok/crok.env
APP=/opt/crok/app
NODE=/opt/crok/bin/crok-node
die() { printf 'crok module: %s\n' "$*" >&2; exit 1; }
DRY=${CROK_MODULE_DRY_RUN:-0}
run() { if [ "$DRY" = 1 ]; then echo "+ $*"; else "$@"; fi; }

field() { # field ID N
  grep -v '^#' "$MANIFEST" | awk -F'|' -v id="$1" -v n="$2" '$1==id { print $n; exit }'
}
ids() { grep -v '^#' "$MANIFEST" | awk -F'|' 'NF>1 { print $1 }'; }
known() { [ -n "$(field "$1" 1)" ]; }
state_of() { [ -r "$STATE" ] && grep -E "^$1=" "$STATE" | tail -n1 | cut -d= -f2- || true; }
set_state() {
  tmp=$(mktemp); { [ -r "$STATE" ] && grep -v -E "^$1=" "$STATE" || true; } > "$tmp"
  printf '%s=%s\n' "$1" "$2" >> "$tmp"; run install -m 640 -o root -g crok "$tmp" "$STATE" 2>/dev/null || run install -m 640 "$tmp" "$STATE"; rm -f "$tmp"
}
env_get() {
  # After crok_load_env, the process environment is crok.env then env.d (later wins).
  if [ "${CROK_ENV_LOADED:-0}" = 1 ]; then
    eval "v=\${$1-}"
    if [ -n "$v" ]; then
      printf '%s' "$v"
      return 0
    fi
  fi
  if [ -r "$ENV" ]; then
    grep -E "^$1=" "$ENV" | tail -n1 | cut -d= -f2- || true
    return 0
  fi
  return 0
}
env_set() { # env_set KEY VALUE (value never echoed)
  [ -w "$ENV" ] || [ "$DRY" = 1 ] || die "cannot write $ENV"
  [ "$DRY" = 1 ] && { echo "+ set $1 in crok.env"; return; }
  tmp=$(mktemp); grep -v -E "^$1=" "$ENV" > "$tmp" || true
  printf '%s=%s\n' "$1" "$2" >> "$tmp"; cat "$tmp" > "$ENV"; rm -f "$tmp"
}
env_unset() { [ "$DRY" = 1 ] && { echo "+ unset $1 in crok.env"; return; }; [ -w "$ENV" ] || return 0
  tmp=$(mktemp); grep -v -E "^$1=" "$ENV" > "$tmp" || true; cat "$tmp" > "$ENV"; rm -f "$tmp"; }
units_active() { # prints "active" only if all units are active
  u=$(echo $1); [ -n "$u" ] || { echo "-"; return; }
  for x in $u; do [ "$(systemctl is-active "$x" 2>/dev/null || true)" = active ] || { echo "stopped"; return; }; done
  echo active
}
public_host() {
  h=$(env_get BETTER_AUTH_URL | sed -E 's#^https?://##; s#[:/].*$##')
  [ -n "$h" ] && [ "$h" != crok.example.com ] && { echo "$h"; return; }
  hostname -I 2>/dev/null | awk '{print $1}'
}

# ---- per-module configure / unconfigure ------------------------------------------------
configure_recruit() {
  # Debian's clamd socket. freshclam must fetch signatures before clamd starts.
  run systemctl enable --now clamav-freshclam
  env_set CLAMD_SOCKET /run/clamav/clamd.ctl
  # crok must be able to reach the socket (clamav group).
  getent group clamav >/dev/null 2>&1 && run adduser crok clamav >/dev/null 2>&1 || true
}
unconfigure_recruit() { env_unset CLAMD_SOCKET; }

# STUN/TURN 3478, TURN-over-TLS 5349, relay media 49160-49200. Same set as ops/turn.
open_chat_firewall() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    run ufw allow 3478/udp
    run ufw allow 3478/tcp
    run ufw allow 5349/tcp
    run ufw allow 49160:49200/udp
  fi
  echo "chat: open UDP+TCP 3478, TCP 5349, and UDP 49160-49200 to this box for calls across the internet."
}
configure_chat() {
  host=$(public_host); [ -n "$host" ] || die "set the public hostname first (sudo crok setup proxy --hostname NAME)"
  case "$host" in *[!A-Za-z0-9.-]*) die "bad hostname '$host'";; esac
  secret=$(env_get TURN_SECRET)
  [ -n "$secret" ] || secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  cert=/etc/coturn/tls/fullchain.pem
  pkey=/etc/coturn/tls/privkey.pem
  # Standard denied peer ranges, assembled so the template carries no literal private range.
  cgnat_range="$(printf "%s.%s" 100 64).0.0-$(printf "%s.%s" 100 127).255.255"
  rfc1918_192_range="$(printf "%s.%s" 192 168).0.0-$(printf "%s.%s" 192 168).255.255"
  if [ "$DRY" = 1 ]; then echo "+ write /etc/turnserver.conf (realm $host, TLS 5349)"; else
    umask 027
    install -d -m 750 "$ROOT/etc/coturn/tls"
    chown root:turnserver "$ROOT/etc/coturn/tls" 2>/dev/null || true
    sed -e "s#@REALM@#$host#g" -e "s#@SECRET@#$secret#g" -e "s#@CERT@#$cert#g" -e "s#@PKEY@#$pkey#g" -e "s#@CGNAT_RANGE@#${cgnat_range}#g" -e "s#@RFC1918_192_RANGE@#${rfc1918_192_range}#g" \
      "$ROOT/opt/crok/modules/turnserver.conf.in" > "$ROOT/etc/turnserver.conf"
    chown root:turnserver "$ROOT/etc/turnserver.conf" 2>/dev/null || true; chmod 640 "$ROOT/etc/turnserver.conf"
    # Debian ships coturn disabled until TURNSERVER_ENABLED=1.
    [ -f "$ROOT/etc/default/coturn" ] && sed -i 's/^#\{0,1\}TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' "$ROOT/etc/default/coturn"
    if [ ! -s "$ROOT$cert" ] || [ ! -s "$ROOT$pkey" ]; then
      echo "chat: $cert and $pkey are missing. coturn will not start until both exist (ops/turn)."
    fi
  fi
  env_set TURN_SECRET "$secret"; unset secret
  env_set TURN_URLS "turn:$host:3478?transport=udp,turn:$host:3478?transport=tcp,turns:$host:5349?transport=tcp"
  open_chat_firewall
}
unconfigure_chat() { env_unset TURN_URLS; } # keep TURN_SECRET so re-enable keeps old credentials valid

configure_engineering() {
  if command -v dwg2dxf >/dev/null 2>&1; then
    echo "engineering: dwg2dxf is installed. It runs as a separate process and is not linked into CROK."
  else
    echo "engineering: dwg2dxf was not found. DWG preview stays off until libredwg-tools is on PATH."
  fi
}
unconfigure_engineering() { true; }

# ---- commands ------------------------------------------------------------------------------
cmd_list() {
  printf '%-10s %-8s %-9s %-9s %s\n' MODULE STATE UNITS DEFAULT NOTES
  for id in $(ids); do
    st=$(state_of "$id"); apt=$(field "$id" 3)
    [ "$apt" = manual ] && st=manual
    printf '%-10s %-8s %-9s %-9s %s\n' "$id" "${st:-off}" "$(units_active "$(field "$id" 4) $(field "$id" 5)")" "$(field "$id" 2)" "$(field "$id" 7)"
  done
}

cmd_enable() {
  id=${1:-}; yes=${2:-}; [ -n "$id" ] || die "usage: crok module enable ID"
  known "$id" || die "no services for module '$id' (see: crok module list)"
  apt=$(field "$id" 3)
  [ "$apt" = manual ] && die "$id is not apt-installed yet. $(field "$id" 7)"
  echo "crok module: enabling $id (packages: $apt)"
  [ "$yes" = --yes ] || [ "$DRY" = 1 ] || [ ! -t 0 ] || { printf 'Install and start these now? [y/N] '; read -r a; case "$a" in y|Y|yes) ;; *) die "cancelled";; esac; }
  # shellcheck disable=SC2086
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $apt || die "apt-get install failed for $apt"
  "configure_$(echo "$id" | tr - _)"
  for u in $(field "$id" 4) $(field "$id" 5); do run systemctl enable "$u" >/dev/null 2>&1 || true; run systemctl restart "$u" || echo "warning: $u did not start (journalctl -u $u)" >&2; done
  set_state "$id" on
  run systemctl try-restart crok.service || true
  echo "crok module: $id on."
}

cmd_disable() {
  id=${1:-}; [ -n "$id" ] || die "usage: crok module disable ID"
  known "$id" || die "no services for module '$id'"
  [ "$(field "$id" 3)" = manual ] && die "$id is managed by hand. $(field "$id" 7)"
  for u in $(field "$id" 5) $(field "$id" 4); do run systemctl disable --now "$u" >/dev/null 2>&1 || true; done
  "unconfigure_$(echo "$id" | tr - _)"
  set_state "$id" off
  run systemctl try-restart crok.service || true
  echo "crok module: $id off (packages and data kept; apt remove them yourself if wanted)."
}

cmd_sync() {
  apply=${1:-}
  overrides=$( [ -n "${CROK_MODULE_OVERRIDES+x}" ] && printf '%s\n' "$CROK_MODULE_OVERRIDES" || (cd "$APP" && "$NODE" "$APP/scripts/crok-modules-db.mjs") ) || die "cannot read Company Modules from the database"
  todo=0
  for id in $(ids); do
    [ "$(field "$id" 3)" = manual ] && continue
    status=$(printf '%s\n' "$overrides" | awk -v id="$id" '$1==id {print $2; exit}')
    status=${status:-$(field "$id" 2)}
    case "$status" in live|beta) want=on ;; *) want=off ;; esac
    have=$(state_of "$id"); have=${have:-off}
    [ "$want" = "$have" ] && { printf '%-10s %s (Company Modules: %s)\n' "$id" "$have" "$status"; continue; }
    todo=$((todo+1))
    printf '%-10s %s -> %s (Company Modules: %s)\n' "$id" "$have" "$want" "$status"
    if [ "$apply" = --apply ]; then
      if [ "$want" = on ]; then cmd_enable "$id" --yes; else cmd_disable "$id"; fi
    fi
  done
  [ "$todo" = 0 ] || [ "$apply" = --apply ] || echo "Run: sudo crok module sync --apply"
}

# Tests source this file and call configure_chat. A normal run falls through.
if [ "${CROK_MODULE_SOURCE_ONLY:-0}" = 1 ]; then
  return 0 2>/dev/null || exit 0
fi

[ -r "$MANIFEST" ] || die "manifest missing: $MANIFEST"
sub=${1:-list}; [ $# -gt 0 ] && shift
case "$sub" in
  list|status) cmd_list ;;
  enable) [ "$(id -u)" = 0 ] || [ "$DRY" = 1 ] || die "run as root."; cmd_enable "$@" ;;
  disable) [ "$(id -u)" = 0 ] || [ "$DRY" = 1 ] || die "run as root."; cmd_disable "$@" ;;
  sync) [ "$(id -u)" = 0 ] || [ "$DRY" = 1 ] || die "run as root."; cmd_sync "$@" ;;
  -h|--help|help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown subcommand '$sub' (try: crok module help)" ;;
esac
