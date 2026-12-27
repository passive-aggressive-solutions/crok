#!/bin/sh
# crok setup db: local PostgreSQL for CROK (idempotent; safe to re-run).
#  - installs/starts PostgreSQL if needed
#  - creates role "crok" (LOGIN, no superuser) and database "crok" in UTF8 from template0
#    (locale C.UTF-8, or en_US.UTF-8 when C.UTF-8 is not installed)
#  - writes DATABASE_URL (TCP 127.0.0.1, scram password) to /etc/crok/crok.env (640 root:crok)
# The generated password goes straight into PostgreSQL (via stdin) and crok.env. It is never printed.
set -eu
cd /tmp  # postgres cannot read /root; avoids "could not change directory" noise
ENV=/etc/crok/crok.env
die() { printf 'crok setup db: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root."
[ -f "$ENV" ] || die "$ENV is missing (is the crok package installed?)."
. /opt/crok/lib/load-env.sh
crok_load_env

# Supported PostgreSQL: 16 from the PostgreSQL project's apt repo (PGDG) by default,
# falling back to the distro's own version (Debian 12: 15, Ubuntu 24.04: 16) when PGDG is unreachable.
# Override: CROK_PG_VERSION=17, or CROK_PG_SOURCE=distro to skip PGDG.
PG_WANT=${CROK_PG_VERSION:-17}
PG_SOURCE=${CROK_PG_SOURCE:-pgdg}
export DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8
PGDG_LIST=/etc/apt/sources.list.d/pgdg.list
PGDG_KEY=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
add_pgdg() {
  . /etc/os-release
  code=${VERSION_CODENAME:-}
  [ -n "$code" ] || return 1
  command -v curl >/dev/null 2>&1 || apt-get install -y -q curl ca-certificates >/dev/null || return 1
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL --max-time 30 https://www.postgresql.org/media/keys/ACCC4CF8.asc -o "$PGDG_KEY.part" || { rm -f "$PGDG_KEY.part"; return 1; }
  mv "$PGDG_KEY.part" "$PGDG_KEY"
  echo "deb [signed-by=$PGDG_KEY] https://apt.postgresql.org/pub/repos/apt $code-pgdg main" > "$PGDG_LIST"
  apt-get update -q >/dev/null 2>&1 || { rm -f "$PGDG_LIST"; apt-get update -q >/dev/null 2>&1; return 1; }
}
# apt-cache show succeeds for merely-referenced (virtual) names, so ask for a real candidate.
has_candidate() { apt-cache policy "$1" 2>/dev/null | grep -q 'Candidate: [0-9]'; }
have_pg() { ls /usr/lib/postgresql/*/bin/postgres >/dev/null 2>&1; }
if ! have_pg; then
  installed=""
  if [ "$PG_SOURCE" = pgdg ]; then
    if has_candidate "postgresql-$PG_WANT" || { add_pgdg && has_candidate "postgresql-$PG_WANT"; }; then
      apt-get install -y -q "postgresql-$PG_WANT" >/dev/null && installed="PostgreSQL $PG_WANT"
    fi
    [ -n "$installed" ] || echo "crok setup db: PostgreSQL $PG_WANT (PGDG) not available; using the distro version." >&2
  fi
  if [ -z "$installed" ]; then
    apt-get install -y -q postgresql >/dev/null || die "could not install postgresql."
    installed="distro PostgreSQL"
  fi
  echo "Installed $installed."
fi
command -v pg_lsclusters >/dev/null 2>&1 || die "postgresql-common is missing (pg_lsclusters)."
# Pick the newest cluster; create one (UTF8) if none exists. The crok database itself is always
# created UTF8 from template0, so an older SQL_ASCII cluster can't make it non-UTF8.
cl=$(pg_lsclusters -h 2>/dev/null | sort -k1,1V | tail -n1 || true)
if [ -z "$cl" ]; then
  ver=$(ls /usr/lib/postgresql | sort -V | tail -n1)
  if ! pg_createcluster --encoding=UTF8 --locale=C.UTF-8 "$ver" main >/dev/null; then
    pg_createcluster --encoding=UTF8 --locale=en_US.UTF-8 "$ver" main >/dev/null \
      || die "could not create a UTF8 cluster (tried C.UTF-8 and en_US.UTF-8)."
  fi
  cl=$(pg_lsclusters -h | sort -k1,1V | tail -n1)
fi
ver=$(echo "$cl" | awk '{print $1}'); name=$(echo "$cl" | awk '{print $2}'); port=$(echo "$cl" | awk '{print $3}')
if ! echo "$cl" | grep -q online; then
  if [ -d /run/systemd/system ]; then systemctl enable --now "postgresql@$ver-$name" >/dev/null 2>&1 || pg_ctlcluster "$ver" "$name" start
  else pg_ctlcluster "$ver" "$name" start; fi
fi
psqlq() { runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -p "$port" "$@"; }
i=0; until psqlq -tAc 'select 1' >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 30 ] || die "PostgreSQL did not start."; sleep 1; done

# Reuse an existing working URL (keeps the password stable across re-runs/upgrades).
# Prefer the URL systemd would use (crok.env, then env.d). Do not mint a second one.
cur=${DATABASE_URL:-}
have_role=$(psqlq -tAc "select 1 from pg_roles where rolname='crok'")
[ "$have_role" = 1 ] || psqlq -c "create role crok login nosuperuser nocreatedb nocreaterole"
if [ -z "$cur" ] || [ -z "$have_role" ]; then
  pw=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf "alter role crok password '%s';\n" "$pw" | psqlq >/dev/null
  url="postgresql://crok:$pw@127.0.0.1:$port/crok"
  unset pw
  tmp=$(mktemp /etc/crok/.crok.env.XXXXXX)
  grep -v '^DATABASE_URL=' "$ENV" > "$tmp" || true
  printf 'DATABASE_URL=%s\n' "$url" >> "$tmp"
  unset url
  chown root:crok "$tmp"; chmod 640 "$tmp"; mv "$tmp" "$ENV"
  echo "DATABASE_URL written to $ENV (password not shown)."
fi
chown root:crok "$ENV"; chmod 640 "$ENV"

if [ "$(psqlq -tAc "select 1 from pg_database where datname='crok'")" != 1 ]; then
  if runuser -u postgres -- createdb -p "$port" -O crok -E UTF8 --locale=C.UTF-8 -T template0 crok; then
    echo "Database crok created (UTF8, C.UTF-8)."
  elif runuser -u postgres -- createdb -p "$port" -O crok -E UTF8 --locale=en_US.UTF-8 -T template0 crok; then
    echo "Database crok created (UTF8, en_US.UTF-8)."
  else
    die "could not create database crok with ENCODING UTF8 (tried locale C.UTF-8 and en_US.UTF-8, template0)."
  fi
fi
enc=$(psqlq -tAc "select pg_encoding_to_char(encoding) from pg_database where datname='crok'")
[ "$enc" = UTF8 ] || die "database crok exists with encoding $enc; it must be UTF8. Drop it (if empty) and re-run."
psqlq -d crok -c "grant all on schema public to crok" >/dev/null
# Remember the cluster so backup/restore use matching client tools.
printf 'PG_VERSION=%s\nPG_CLUSTER=%s\nPG_PORT=%s\n' "$ver" "$name" "$port" > /etc/crok/pg.conf
chmod 644 /etc/crok/pg.conf
echo "PostgreSQL $ver ($name, port $port): database crok ready."
# crok_app is the app login. The owner URL moves to /etc/crok/migrate.url.
# A re-run keeps the existing app password.
if [ -f "$(dirname "$0")/setup-app-role.sh" ]; then
  sh "$(dirname "$0")/setup-app-role.sh" --apply
else
  echo "crok setup db: setup-app-role.sh is missing, so crok_app was not created." >&2
fi
# Visibility drop-in. Does not restart Postgres; it prints the exact next command.
tune=$(dirname "$0")/db-tune.sh
if [ -f "$tune" ]; then
  sh "$tune"
else
  echo "crok setup db: db-tune.sh is missing, so visibility settings were not written." >&2
fi
