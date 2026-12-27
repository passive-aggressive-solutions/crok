#!/bin/sh
# crok setup demo: turn this install into a throwaway demo (installer phase 8).
#
#   sudo crok setup demo [--hostname NAME] [--mail console|smtp]   switch on, load sample data
#   sudo crok setup demo --reset                                   wipe + reseed now
#   sudo crok setup demo --status
#
# Sets CROK_DEMO_MODE=1 in /etc/crok/crok.env (the app's own guards then refuse a Neon host, public
# database hosts, and the production URL), turns off the core cron timers, loads the
# sample company and enables the nightly crok-demo-reset.timer (03:30 America/New_York).
# Demo mode WIPES the database every night, so it refuses a database that has real users.
set -eu
ENV=/etc/crok/crok.env
CONF=/etc/crok/demo.conf
APP=/opt/crok/app
NODE=/opt/crok/bin/crok-node
mode=on hostname="" mail=""
while [ $# -gt 0 ]; do
  case "$1" in
    --reset) mode=reset ;;
    --status) mode=status ;;
    --hostname) hostname=$2; shift ;;
    --mail) mail=$2; shift ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "crok setup demo: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "crok setup demo: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root (sudo)."
[ -r "$ENV" ] || die "missing $ENV (is crok installed?)"
. /opt/crok/lib/load-env.sh
crok_load_env

if [ "$mode" = status ]; then
  if [ -r "$CONF" ] && [ "${CROK_DEMO_MODE:-}" = 1 ]; then
    echo "Demo:     on (nightly reset $(systemctl is-enabled crok-demo-reset.timer 2>/dev/null || echo unknown))"
  else
    echo "Demo:     off"
  fi
  exit 0
fi

set_env() { # KEY VALUE: replace or append in crok.env, value never printed
  if grep -q "^$1=" "$ENV"; then
    tmp=$(mktemp); awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==k{print k"="v; next} {print}' "$ENV" > "$tmp"
    cat "$tmp" > "$ENV"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$1" "$2" >> "$ENV"
  fi
}
run_reset() {
  if [ -d /run/systemd/system ]; then
    systemctl start crok-demo-reset.service || die "reset failed (journalctl -u crok-demo-reset)."
  else
    (cd "$APP" && runuser -u crok -- "$NODE" --experimental-strip-types --no-warnings scripts/demo/reset.mjs) || die "reset failed."
  fi
}

if [ "$mode" = reset ]; then
  [ -r "$CONF" ] || die "this install is not a demo (sudo crok setup demo)."
  run_reset; echo "crok setup demo: sample data reloaded."; exit 0
fi

case "${DATABASE_URL:-}" in
  postgres*) ;;
  *) die "no database yet. Run: sudo crok setup db" ;;
esac
case "$mail" in ""|console|smtp) ;; *) die "--mail must be console or smtp" ;; esac

# Same guard the app uses (Neon host / public host / production URL), checked before touching anything.
if [ ! -r "$CONF" ]; then
  (CROK_DEMO_MODE=1; export CROK_DEMO_MODE; cd "$APP" && "$NODE" --experimental-strip-types --no-warnings --input-type=module -e '
    const { demoRefusal } = await import("/opt/crok/app/src/lib/demo/demo-core.ts");
    const why = demoRefusal(process.env); if (why) { console.error(why); process.exit(1); }
    const { pgClientOptions } = await import("./scripts/db-ca.mjs");
    const pg = (await import("pg")).default; const c = new pg.Client(pgClientOptions(process.env.DATABASE_URL));
    await c.connect();
    try {
      const t = await c.query("select to_regclass($1) as t", ["public.user"]);
      if (t.rows[0].t) {
        const n = await c.query("select count(*)::int as n from \"user\" where email not like $1", ["%.invalid"]);
        if (n.rows[0].n > 0) { console.error(`database has ${n.rows[0].n} real user(s); demo mode wipes it nightly. Use a fresh install.`); process.exit(1); }
      }
    } finally { await c.end(); }') || die "refusing demo mode (see above)."
fi

set_env CROK_DEMO_MODE 1
grep -q '^DEMO_MAIL_TRANSPORT=' "$ENV" || set_env DEMO_MAIL_TRANSPORT console
[ -n "$mail" ] && set_env DEMO_MAIL_TRANSPORT "$mail"
grep -q '^DEMO_ALLOWED_HOSTS=' "$ENV" || set_env DEMO_ALLOWED_HOSTS ""
if [ -n "$hostname" ]; then
  set_env BETTER_AUTH_URL "https://$hostname"
  set_env CROK_PUBLIC_URL "https://$hostname"
fi
printf 'DEMO=1\nSINCE=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$CONF"; chmod 644 "$CONF"

if [ -d /run/systemd/system ]; then
  systemctl daemon-reload
  # Real-service jobs stay off on a demo (the app also answers them 503).
  systemctl disable --now crok-cron-price-cutover.timer crok-cron-pid-step.timer crok-cron-telemetry-prune.timer crok-cron-recruit-scan.timer crok-cron-seeker-sweep.timer crok-cron-job-feed.timer crok-cron-knox-sweep.timer crok-cron-demo-wipe.timer >/dev/null 2>&1 || true
  systemctl disable --now crok-backup.timer crok-backup-request.path >/dev/null 2>&1 || true
  systemctl enable crok-demo-reset.timer >/dev/null
fi
echo "crok setup demo: loading sample data (Acme Demo Builders) ..."
run_reset
[ -d /run/systemd/system ] && systemctl start crok-demo-reset.timer
echo "crok setup demo: on. Sign-in is a one-time email link; with DEMO_MAIL_TRANSPORT=console read it with:"
echo "  journalctl -u crok | grep 'magic link'"
