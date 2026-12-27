#!/bin/sh
# Create crok_app on a local Postgres and point the app at it.
# Idempotent. A second run keeps the existing password unless --rotate.
# The password is written to /etc/crok/env.d/database.env mode 600 and is
# not printed. The owner URL is /etc/crok/migrate.url mode 600, not env.d.
# A host with no local Postgres is left unchanged (the remote database host
# creates the role; this machine only stores the URLs when --apply can see
# a local cluster).
set -eu
ENV=${CROK_ENV_FILE:-/etc/crok/crok.env}
ENV_DIR=${CROK_ENV_DIR:-/etc/crok/env.d}
APP_ENV="$ENV_DIR/database.env"
OWNER_FILE=${CROK_MIGRATE_URL_FILE:-/etc/crok/migrate.url}
mode=apply
if [ "${1:-}" = "--ensure-role" ]; then mode=ensure
elif [ "${1:-}" = "--rotate" ]; then mode=rotate
elif [ "${1:-}" = "--apply" ] || [ -z "${1:-}" ]; then mode=apply
else
  echo "usage: crok setup app-role [--rotate]" >&2
  exit 2
fi
die() { printf 'crok setup app-role: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root."

port=""
if [ -r /etc/crok/pg.conf ]; then
  # shellcheck disable=SC1091
  PG_PORT=""
  . /etc/crok/pg.conf
  port=${PG_PORT:-}
fi
psqlq() {
  if [ -n "$port" ]; then
    runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -p "$port" "$@"
  else
    runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 "$@"
  fi
}
if ! command -v runuser >/dev/null 2>&1 || ! psqlq -d postgres -tAc 'select 1' >/dev/null 2>&1; then
  if [ "$mode" = apply ]; then
    echo "crok setup app-role: no local Postgres. On the database host, create crok_app before migrate. The app login was not changed." >&2
  fi
  exit 0
fi

have=$(psqlq -d postgres -tAc "select 1 from pg_roles where rolname='crok_app'" | tr -d '[:space:]')
if [ "$have" != 1 ]; then
  psqlq -d postgres -c "CREATE ROLE crok_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT NOREPLICATION" >/dev/null
fi
psqlq -d postgres -c "ALTER ROLE crok_app NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT NOREPLICATION" >/dev/null
if [ "$mode" = ensure ]; then
  exit 0
fi

install -d -m 750 -o root -g crok "$ENV_DIR"

url_user() {
  node -e 'let d="";process.stdin.on("data",(c)=>d+=c);process.stdin.on("end",()=>{const raw=d.trim().replace(/^["'\'']|["'\'']$/g,""); if(!raw){process.stdout.write(""); return;} try{process.stdout.write(decodeURIComponent(new URL(raw).username));}catch{process.exit(2);}});'
}
rewrite_app_url() {
  node -e 'let d="";process.stdin.on("data",(c)=>d+=c);process.stdin.on("end",()=>{const parts=d.split("\n"); const raw=(parts[0]||"").trim().replace(/^["'\'']|["'\'']$/g,""); const pw=(parts[1]||"").trim(); const u=new URL(raw); u.username="crok_app"; u.password=pw; process.stdout.write(u.toString());});'
}

owner=""
if [ -r "$OWNER_FILE" ]; then
  owner=$(awk 'NF && $1 !~ /^#/ { print; exit }' "$OWNER_FILE")
fi
if [ -z "$owner" ] && [ -r "$ENV" ]; then
  line=$(grep '^DATABASE_URL=' "$ENV" | head -n 1 | cut -d= -f2- || true)
  user=$(printf '%s' "$line" | url_user || true)
  if [ "$user" = crok ]; then owner=$line; fi
fi
if [ -z "$owner" ]; then
  line=${DATABASE_URL:-}
  user=$(printf '%s' "$line" | url_user || true)
  if [ "$user" = crok ]; then owner=$line; fi
fi
# An existing app file may still be the owner login from before the cutover.
if [ -z "$owner" ] && [ -e "$APP_ENV" ]; then
  line=$(grep '^DATABASE_URL=' "$APP_ENV" | head -n 1 | cut -d= -f2- || true)
  user=$(printf '%s' "$line" | url_user || true)
  if [ "$user" = crok ]; then owner=$line; fi
fi
[ -n "$owner" ] || die "the owner login is not in $OWNER_FILE or $ENV. The app login was not changed."
case "$owner" in
  \"*\") owner=${owner#\"}; owner=${owner%\"} ;;
esac

umask 077
if [ ! -e "$OWNER_FILE" ] || [ "$mode" = rotate ]; then
  tmp=$(mktemp /etc/crok/.migrate.url.XXXXXX)
  printf '%s\n' "$owner" > "$tmp"
  chown root:root "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$OWNER_FILE"
fi
chown root:root "$OWNER_FILE"
chmod 600 "$OWNER_FILE"

app_user=""
if [ -e "$APP_ENV" ]; then
  line=$(grep '^DATABASE_URL=' "$APP_ENV" | head -n 1 | cut -d= -f2- || true)
  app_user=$(printf '%s' "$line" | url_user || true)
fi
need_pw=0
if [ "$mode" = rotate ] || [ "$app_user" != crok_app ]; then need_pw=1; fi
if [ "$need_pw" = 1 ]; then
  pw=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf "ALTER ROLE crok_app WITH LOGIN PASSWORD '%s';\n" "$pw" | psqlq -d postgres >/dev/null
  app_url=$(printf '%s\n%s\n' "$owner" "$pw" | rewrite_app_url)
  unset pw
  case "$app_url" in
    *\"*) die "the app URL could not be stored." ;;
  esac
  tmp=$(mktemp /etc/crok/.database.env.XXXXXX)
  printf 'DATABASE_URL="%s"\n' "$app_url" > "$tmp"
  unset app_url
  chown root:root "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$APP_ENV"
  if [ -f "$ENV" ]; then
    line=$(grep '^DATABASE_URL=' "$ENV" | head -n 1 | cut -d= -f2- || true)
    user=$(printf '%s' "$line" | url_user || true)
    if [ "$user" = crok ]; then
      tmp=$(mktemp /etc/crok/.crok.env.XXXXXX)
      grep -v '^DATABASE_URL=' "$ENV" > "$tmp" || true
      printf '\n# The app login is /etc/crok/env.d/database.env. The owner login is /etc/crok/migrate.url.\n' >> "$tmp"
      chown root:crok "$tmp"
      chmod 640 "$tmp"
      mv "$tmp" "$ENV"
    fi
  fi
  unset owner
fi
chown root:root "$APP_ENV"
chmod 600 "$APP_ENV"
echo "crok_app login is in $APP_ENV (password not shown)."
