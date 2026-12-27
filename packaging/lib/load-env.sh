# Source CROK settings the same way systemd does: crok.env first, then
# env.d/*.env in lexical order (a later file wins). If DATABASE_URL has no
# sslrootcert, append CROK_DB_CA or /etc/crok/postgres-ca.crt so every client
# and pg_dump verifies the same CA.
# CROK_ENV_FILE and CROK_ENV_DIR override the paths (tests). Production leaves
# them unset.
crok_load_env() {
  env_file=${CROK_ENV_FILE:-/etc/crok/crok.env}
  env_dir=${CROK_ENV_DIR:-/etc/crok/env.d}
  if [ -r "$env_file" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$env_file"
    set +a
  fi
  for f in "$env_dir"/*.env; do
    [ -r "$f" ] || continue
    set -a
    # shellcheck disable=SC1090
    . "$f"
    set +a
  done
  crok_apply_db_ca
  CROK_ENV_LOADED=1
  export CROK_ENV_LOADED
}

crok_apply_db_ca() {
  [ -n "${DATABASE_URL:-}" ] || return 0
  case "$DATABASE_URL" in
    *sslrootcert=*) return 0 ;;
  esac
  ca=${CROK_DB_CA:-}
  if [ -z "$ca" ] && [ -r /etc/crok/postgres-ca.crt ]; then ca=/etc/crok/postgres-ca.crt; fi
  [ -n "$ca" ] || return 0
  case "$ca" in
    /[A-Za-z0-9._/-]*) ;;
    *) return 0 ;;
  esac
  case "$DATABASE_URL" in
    *\?*) DATABASE_URL="${DATABASE_URL}&sslrootcert=${ca}" ;;
    *) DATABASE_URL="${DATABASE_URL}?sslrootcert=${ca}" ;;
  esac
  export DATABASE_URL
}
