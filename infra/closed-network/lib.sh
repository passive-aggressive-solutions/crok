# Shared helpers for the closed-network kit. Sourced, not run.
# Every script in this folder is a dry run unless it is given --apply (or --run for checks).

kit_log() { printf '%s\n' "$*"; }
kit_plan() { printf '  would: %s\n' "$*"; }
kit_fail() { printf 'FAIL: %s\n' "$*" >&2; }

# True for loopback, RFC 1918, CGNAT/overlay VPN (100.64/10), link-local, and IPv6 ULA/loopback.
kit_private_ip() {
  local ip=$1
  case "$ip" in
    127.*|10.*|169.254.*|::1|fc*|fd*|FC*|FD*|fe80:*|FE80:*) return 0 ;;
    172.1[6-9].*|172.2[0-9].*|172.3[0-1].*) return 0 ;;
  esac
  # RFC 1918 192.168/16, checked by octet so the range is not spelled out here.
  if [[ $ip =~ ^([0-9]+)\.([0-9]+)\. ]]; then
    (( BASH_REMATCH[1] == 192 && BASH_REMATCH[2] == 168 )) && return 0
  fi
  if [[ $ip =~ ^100\.([0-9]+)\. ]]; then
    local b=${BASH_REMATCH[1]}
    (( b >= 64 && b <= 127 )) && return 0
  fi
  return 1
}

# Host part of a URL (no scheme, port, path, or user).
kit_url_host() {
  local u=${1#*://}
  u=${u%%/*}
  u=${u##*@}
  if [[ $u == \[* ]]; then u=${u#[}; u=${u%%]*}; else u=${u%%:*}; fi
  printf '%s' "$u"
}
