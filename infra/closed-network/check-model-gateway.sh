#!/usr/bin/env bash
# Local AI check for a closed network: the model gateway CROK and the coder use is on a
# private address, answers, and lists models; and no cloud AI key is configured.
#
#   infra/closed-network/check-model-gateway.sh                               # dry run: print the plan
#   infra/closed-network/check-model-gateway.sh --run [--env-file FILE]       # run the checks (read-only)
#
# Read-only either way. Key values are never printed: only whether a key name is set.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib.sh"

RUN=0; ENV_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --run) RUN=1 ;;
    --env-file) ENV_FILE=${2:?--env-file FILE}; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) kit_fail "unknown option $1"; exit 2 ;;
  esac
  shift
done

URL_VARS="OLLAMA_URL OLLAMA_BASE_URL OLLAMA_API_BASE LOCAL_AI_URL"
CLOUD_KEYS="XAI_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY GROQ_API_KEY"

if [ "$RUN" != 1 ]; then
  kit_log "DRY RUN. Nothing is contacted. Add --run (and --env-file /etc/crok/crok.env) to check."
  kit_plan "read $URL_VARS from the environment or --env-file"
  kit_plan "resolve each host and require a private, loopback, or overlay VPN address"
  kit_plan "GET <url>/api/tags (Ollama) and count the models; the gateway token is sent if OLLAMA_GATEWAY_TOKEN is set"
  kit_plan "report whether any of $CLOUD_KEYS is set (names only, never values)"
  exit 0
fi

if [ -n "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

fails=0; checked=0
for v in $URL_VARS; do
  url=${!v:-}
  [ -n "$url" ] || continue
  checked=$((checked + 1))
  host=$(kit_url_host "$url")
  ips=$(getent ahosts "$host" 2>/dev/null | awk '{print $1}' | sort -u || true)
  [ -n "$ips" ] || ips=$host
  for ip in $ips; do
    if kit_private_ip "$ip"; then kit_log "ok    $v host $host -> $ip (private)"; else kit_fail "$v host $host -> $ip is not a private address"; fails=$((fails + 1)); fi
  done
  auth=()
  if [ -n "${OLLAMA_GATEWAY_TOKEN:-}" ]; then auth=(-H "Authorization: Bearer $OLLAMA_GATEWAY_TOKEN"); fi
  if body=$(curl -fsS --max-time 8 -k "${auth[@]}" "${url%/}/api/tags" 2>/dev/null); then
    n=$(printf '%s' "$body" | grep -o '"name"' | wc -l | tr -d ' ')
    kit_log "ok    $v answers /api/tags with $n model(s)"
  else
    kit_fail "$v did not answer /api/tags"
    fails=$((fails + 1))
  fi
done
[ "$checked" -gt 0 ] || { kit_fail "no local model URL is set ($URL_VARS)"; fails=$((fails + 1)); }

for k in $CLOUD_KEYS; do
  if [ -n "${!k:-}" ]; then kit_fail "$k is set: cloud AI could be reached. Unset it for a closed network."; fails=$((fails + 1)); fi
done

if [ "$fails" -eq 0 ]; then kit_log "PASS: local model gateway only"; else kit_log "FAIL: $fails problem(s)"; exit 1; fi
