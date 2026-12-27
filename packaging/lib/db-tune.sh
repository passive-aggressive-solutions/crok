#!/bin/sh
# crok db tune: write Postgres visibility settings into the cluster conf.d.
# Idempotent. Does not reload or restart Postgres. Prints whether a restart
# is required (shared_preload_libraries) or a reload is enough.
#
#   sudo crok db tune
#   sudo sh scripts/db-tune.sh
#
# Settings:
#   shared_preload_libraries includes pg_stat_statements
#   log_min_duration_statement = 500ms
#   track_io_timing = on
#   idle_in_transaction_session_timeout = 60s
set -eu

die() { printf 'crok db tune: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root."

PG_VERSION=${PG_VERSION:-}
PG_CLUSTER=${PG_CLUSTER:-}
if [ -r /etc/crok/pg.conf ]; then
  # shellcheck disable=SC1091
  . /etc/crok/pg.conf
fi

if [ -z "$PG_VERSION" ] || [ -z "$PG_CLUSTER" ]; then
  command -v pg_lsclusters >/dev/null 2>&1 || die "postgresql-common is missing (pg_lsclusters)."
  cl=$(pg_lsclusters -h 2>/dev/null | sort -k1,1V | tail -n1 || true)
  [ -n "$cl" ] || die "no PostgreSQL cluster. On a machine that should have a local database: sudo crok setup db"
  PG_VERSION=$(echo "$cl" | awk '{print $1}')
  PG_CLUSTER=$(echo "$cl" | awk '{print $2}')
fi

confdir="/etc/postgresql/${PG_VERSION}/${PG_CLUSTER}"
[ -d "$confdir" ] || die "cluster directory $confdir is missing."
pgconf="$confdir/postgresql.conf"
dropdir="$confdir/conf.d"
install -d -m 755 "$dropdir"
drop="$dropdir/crok-visibility.conf"

if [ -f "$pgconf" ] && ! grep -Eq '^[[:space:]]*include_dir[[:space:]]*=' "$pgconf"; then
  printf '\n# Added by crok db tune so conf.d is read.\ninclude_dir = '\''conf.d'\''\n' >> "$pgconf"
  echo "crok db tune: added include_dir = 'conf.d' to $pgconf"
fi

so="/usr/lib/postgresql/${PG_VERSION}/lib/pg_stat_statements.so"
if [ ! -f "$so" ]; then
  export DEBIAN_FRONTEND=noninteractive
  if ! apt-get install -y -q "postgresql-${PG_VERSION}-contrib" >/dev/null 2>&1; then
    apt-get install -y -q postgresql-contrib >/dev/null 2>&1 || die "pg_stat_statements library is missing ($so) and postgresql contrib could not be installed."
  fi
  [ -f "$so" ] || die "pg_stat_statements library is still missing ($so)."
  echo "crok db tune: installed the pg_stat_statements library."
fi

port=""
if command -v pg_lsclusters >/dev/null 2>&1; then
  port=$(pg_lsclusters -h 2>/dev/null | awk -v v="$PG_VERSION" -v n="$PG_CLUSTER" '$1==v && $2==n {print $3; exit}')
fi

psql_show() {
  runuser -u postgres -- psql -X -q -tA -p "$port" -c "show $1" 2>/dev/null | head -n1 | tr -d '[:space:]' || true
}

# Libraries already in effect, so this file does not drop a library someone else loaded.
running_preload=""
postgres_up=0
if [ -n "$port" ] && psql_show server_version >/dev/null 2>&1; then
  if runuser -u postgres -- psql -X -q -tA -p "$port" -c 'select 1' >/dev/null 2>&1; then
    postgres_up=1
    running_preload=$(psql_show shared_preload_libraries)
  fi
fi

want_preload="pg_stat_statements"
if [ -n "$running_preload" ]; then
  case ",$running_preload," in
    *,pg_stat_statements,*) want_preload="$running_preload" ;;
    *) want_preload="${running_preload},pg_stat_statements" ;;
  esac
fi

tmp=$(mktemp "$dropdir/.crok-visibility.XXXXXX")
cat > "$tmp" <<EOF
# Written by crok db tune. Safe to replace. Do not edit by hand; re-run the command.
# shared_preload_libraries is read only at server start. The other three reload.
shared_preload_libraries = '${want_preload}'
log_min_duration_statement = 500ms
track_io_timing = on
idle_in_transaction_session_timeout = 60s
EOF
wrote=updated
if [ -f "$drop" ] && cmp -s "$tmp" "$drop"; then
  wrote=unchanged
  rm -f "$tmp"
else
  chmod 644 "$tmp"
  mv "$tmp" "$drop"
fi

echo "crok db tune: ${drop} (${wrote})"
echo "crok db tune: shared_preload_libraries='${want_preload}'"
echo "crok db tune: log_min_duration_statement=500ms"
echo "crok db tune: track_io_timing=on"
echo "crok db tune: idle_in_transaction_session_timeout=60s"

if [ "$postgres_up" != 1 ]; then
  echo "crok db tune: Postgres restart required (the server is not running, so the preload list is not loaded)."
  echo "crok db tune: this script did not restart Postgres."
  echo "crok db tune: next: systemctl restart postgresql"
  exit 0
fi

cur_preload=$(psql_show shared_preload_libraries)
case ",${cur_preload}," in
  *,pg_stat_statements,*)
    echo "crok db tune: no Postgres restart required (pg_stat_statements is already preloaded)."
    ;;
  *)
    echo "crok db tune: Postgres restart required (shared_preload_libraries does not include pg_stat_statements yet)."
    echo "crok db tune: this script did not restart Postgres."
    echo "crok db tune: next: systemctl restart postgresql"
    echo "crok db tune: then on the app host: systemctl restart crok"
    echo "crok db tune: that start runs migrations, which create the pg_stat_statements extension."
    exit 0
    ;;
esac

need_reload=0
cur_log=$(psql_show log_min_duration_statement)
cur_io=$(psql_show track_io_timing)
cur_idle=$(psql_show idle_in_transaction_session_timeout)
case "$cur_log" in
  500ms|500) ;;
  *) need_reload=1 ;;
esac
case "$cur_io" in
  on) ;;
  *) need_reload=1 ;;
esac
case "$cur_idle" in
  60s|1min|60000ms) ;;
  *) need_reload=1 ;;
esac
if [ "$need_reload" = 1 ]; then
  echo "crok db tune: no restart required. A reload is enough for the slow-query log, I/O timing, and idle-in-transaction timeout."
  echo "crok db tune: this script did not reload Postgres."
  echo "crok db tune: next: systemctl reload postgresql"
else
  echo "crok db tune: running settings already match. Nothing to reload."
fi
exit 0
