#!/bin/sh
# Host job for one helper backup request. The app does not run this.
# The only backup command is the labeled backup below.
# That command applies retention after the dump verifies, including a pre-<sha> label.
set -eu
spool=/var/lib/crok/backup-requests
lock=/run/crok-backup-request.lock
mkdir -p /run "$spool"
exec 9>"$lock"
if ! flock -n 9; then
  exit 0
fi
for req in "$spool"/*.request; do
  [ -f "$req" ] || continue
  base=$(basename "$req" .request)
  ok=0
  case "$base" in
    *[!a-z0-9-]*) ok=0 ;;
    *)
      if [ -n "$base" ] && [ "${#base}" -le 48 ]; then
        ok=1
      fi
      ;;
  esac
  if [ "$ok" != 1 ]; then
    rm -f -- "$req"
    continue
  fi
  state=failed
  if /opt/crok/bin/crok backup --label "$base"; then
    state=ok
  fi
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  tmp=$(mktemp "$spool/.result.XXXXXX")
  printf '{"label":"%s","state":"%s","at":"%s"}\n' "$base" "$state" "$now" > "$tmp"
  chmod 640 "$tmp" 2>/dev/null || true
  if id crok >/dev/null 2>&1; then
    chown crok:crok "$tmp" 2>/dev/null || true
  fi
  mv -f "$tmp" "$spool/result.json"
  rm -f -- "$req"
done
exit 0
