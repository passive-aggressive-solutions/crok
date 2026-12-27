#!/usr/bin/env bash
# Prove a CROK install and its local AI coder need no outbound internet connection.
#
#   infra/closed-network/verify-no-egress.sh                     # dry run: print the plan
#   infra/closed-network/verify-no-egress.sh --run [options]     # run the checks (read-only)
#
# Options (with --run):
#   --env-file FILE     CROK environment to scan for public URLs (for example /etc/crok/crok.env)
#   --bundle DIR        a bundle from build-offline-bundle.sh: prove npm ci works with networking cut off
#   --watch SECONDS     watch established TCP connections for that long and flag any public peer
#
# Nothing is changed: no firewall rule, no service, no file outside a scratch folder.
# Exit 0 only when every check that ran passed.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib.sh"

RUN=0; ENV_FILE=""; BUNDLE=""; WATCH=0
while [ $# -gt 0 ]; do
  case "$1" in
    --run) RUN=1 ;;
    --env-file) ENV_FILE=${2:?--env-file FILE}; shift ;;
    --bundle) BUNDLE=${2:?--bundle DIR}; shift ;;
    --watch) WATCH=${2:?--watch SECONDS}; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) kit_fail "unknown option $1"; exit 2 ;;
  esac
  shift
done

if [ "$RUN" != 1 ]; then
  kit_log "DRY RUN. Nothing is contacted or changed. Add --run with the options below."
  kit_plan "--env-file: list every URL setting whose host resolves to a public address (setting name and host only)"
  kit_plan "--bundle: npm ci --offline from the bundle's npm cache inside a network namespace with no network (unshare -rn)"
  kit_plan "--watch N: sample established TCP connections (ss) for N seconds and flag any public remote address"
  kit_plan "always: report whether a public DNS name resolves (on a closed network it should not)"
  exit 0
fi

fails=0
pass() { kit_log "PASS  $*"; }
fail() { kit_fail "$*"; fails=$((fails + 1)); }

# 1. Settings that point outside.
if [ -n "$ENV_FILE" ]; then
  public=0
  while IFS= read -r line; do
    case "$line" in ''|\#*) continue ;; esac
    name=${line%%=*}; value=${line#*=}; value=${value%\"}; value=${value#\"}; value=${value%\'}; value=${value#\'}
    case "$value" in http://*|https://*|postgres://*|postgresql://*|smtp://*|smtps://*) ;; *) continue ;; esac
    host=$(kit_url_host "$value")
    [ -n "$host" ] || continue
    ips=$(getent ahosts "$host" 2>/dev/null | awk '{print $1}' | sort -u || true)
    [ -n "$ips" ] || ips=$host
    for ip in $ips; do
      if ! kit_private_ip "$ip"; then
        if [[ $ip =~ ^[0-9a-fA-F:.]+$ ]]; then fail "$name points at $host ($ip), a public address"; else fail "$name points at $host, which does not resolve to a private address"; fi
        public=1
      fi
    done
  done < "$ENV_FILE"
  [ "$public" -eq 0 ] && pass "every URL setting in $ENV_FILE is private"
fi

# 2. Install with networking cut off.
if [ -n "$BUNDLE" ]; then
  if [ ! -d "$BUNDLE/npm-cache" ] || [ ! -f "$BUNDLE/app-src/package-lock.json" ]; then
    fail "$BUNDLE is not a bundle from build-offline-bundle.sh"
  elif ! command -v unshare >/dev/null; then
    fail "unshare is not available, so the no-network install cannot be proven here"
  else
    WORK=$(mktemp -d)
    trap 'rm -rf "$WORK"' EXIT
    cp "$BUNDLE/app-src/package.json" "$BUNDLE/app-src/package-lock.json" "$WORK/"
    if (cd "$WORK" && unshare -rn npm ci --offline --ignore-scripts --no-audit --no-fund --cache "$BUNDLE/npm-cache" >/dev/null 2>&1); then
      pass "npm ci finished with no network (unshare -rn) from the bundle cache"
    else
      fail "npm ci needed the network, or user namespaces are off (try as root)"
    fi
  fi
fi

# 3. Live connections.
if [ "$WATCH" -gt 0 ] 2>/dev/null; then
  if ! command -v ss >/dev/null; then
    fail "ss (iproute2) is not installed"
  else
    seen=$(mktemp)
    for _ in $(seq 1 "$WATCH"); do
      ss -Htn state established 2>/dev/null | awk '{print $4}' >> "$seen" || true
      sleep 1
    done
    bad=0
    while IFS= read -r peer; do
      ip=${peer%:*}; ip=${ip#[}; ip=${ip%]}; ip=${ip#::ffff:}
      [ -n "$ip" ] || continue
      if ! kit_private_ip "$ip"; then fail "outbound connection to $peer"; bad=1; fi
    done < <(sort -u "$seen")
    rm -f "$seen"
    [ "$bad" -eq 0 ] && pass "no public peer in $WATCH s of established connections"
  fi
fi

# 4. Public DNS (informational).
if getent hosts registry.npmjs.org >/dev/null 2>&1; then
  kit_log "note  public DNS resolves here (registry.npmjs.org). On a closed network it should not."
else
  kit_log "note  public DNS does not resolve here"
fi

if [ "$fails" -eq 0 ]; then kit_log "PASS: no outbound connection needed by the checks that ran"; else kit_log "FAIL: $fails problem(s)"; exit 1; fi
