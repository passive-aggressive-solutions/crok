#!/bin/sh
# crok backup / crok restore: PostgreSQL dumps in /var/lib/crok/backups.
#   backup.sh backup [--label NAME] [--prune]   pg_dump -Fc to crok-<UTC time>[-NAME].dump (+ .sha256)
#   backup.sh restore FILE --yes                 safety backup, then replace database crok with FILE
#   backup.sh list                               backups, newest first
#   backup.sh prune [--dry-run]                  apply retention
#   backup.sh check                              fail if a dump would omit forced row-security rows, or if crok-owned schema names overlap
# Retention (crok.env, never argv): CROK_BACKUP_KEEP_MIN (default 10, at least 1)
# is how many newest dumps to keep. Age never deletes those. CROK_BACKUP_KEEP_DAYS
# (default 14; empty or 0 disables it) removes a dump only when it is past that
# count and older than that many days. Helper dumps labeled pre-<git sha>
# (7 to 40 hex digits) use CROK_BACKUP_KEEP_PRE_DAYS (default 7; empty or 0
# disables it) and CROK_BACKUP_KEEP_PRE_MIN (default 10, at least 1). Prune keeps
# every one of those dumps younger than that many days and the newest that many,
# whichever keeps more. The newest pre-<sha> dump stays. A name that is not that
# pattern is ignored by this rule. A symlink is not removed and is not followed.
# A file whose age cannot be read is not removed by the age rule. Each removal
# is logged. CROK_BACKUP_KEEP_DEPLOYS (unset, empty, or 0 leaves it off) keeps
# the newest N pre-update groups and deletes older pre-update dumps even inside
# the age window. A group is a pre-update dump whose version ends in g<sha>,
# matched with the helper dump for that sha. A short sha and the full sha are
# one group. The helper dump itself is not deleted by N. Nightly dumps are not
# part of N. While N is on, pre-update and pre-<sha> dumps do not fill KEEP_MIN.
# Other labels (pre-restore, pre-upgrade) stay on KEEP_MIN and KEEP_DAYS. The
# newest verified pre-update dump, the PRE_BACKUP path in releases/last, and the
# dumps for the running package SHA and the previous one (FROM and TO, and
# /opt/crok/SHA) are kept. Prune is skipped while the restore lock exists. A
# backup prunes only after the new dump verifies. Helper requests and crok
# update both use that path, so pre-deploy retention runs after a verified
# pre-<sha> dump. A failed dump deletes nothing. crok backup prune can delete
# without writing a new dump. --dry-run deletes nothing and does not write history.
# Nothing outside the backup directory is removed. "." and ".." and a trailing
# slash are collapsed without following links. A symlink that is the backups
# directory itself, including a trailing slash or a dot segment, is refused.
# A symlink in an ancestor, such as /var or /var/lib, is not.
#
# A loopback DATABASE_URL is dumped as the postgres OS user over the local socket.
# That user is a superuser, so forced row security does not hide rows. Restore of
# the schema still uses --role=crok (objects stay owned by crok). Restore of table
# data does not: SET ROLE crok would make the current user subject to FORCE again.
#
# Any other host is dumped from the app machine with pg_dump -h. The app login
# (crok) owns the tables and is subject to FORCE ROW LEVEL SECURITY, so
# pg_dump -U crok exits 1 ("query would be affected by row-level security policy")
# and pg_dump --enable-row-security writes those tables with zero rows.
# Dump uses crok_backup: LOGIN, BYPASSRLS, not a superuser, not a member of
# crok. It may SELECT tables and views and USAGE/SELECT sequences. It must not
# keep INSERT, UPDATE, DELETE, TRUNCATE, or sequence UPDATE, and default
# privileges must not keep those either. While an older package is still
# installed, that package's check requires the write grants, so this check
# warns and continues when they are still there and says to run the revoke.
# Its URL lives in /etc/crok/backup.url (mode 600, root:root), never in env.d
# and never in DATABASE_URL. The host, port, and database name in that URL are
# compared to DATABASE_URL as exact text (crok-db and 192.0.2.33 are not
# equal).
# A remote restore stays on the database named in pg_hba (crok). crok cannot
# CREATE DATABASE, and this host does not ssh to the database host, so the
# restore cannot open a scratch database. The filtered archive is one
# transaction: pg_restore drops constraints before tables, then reloads schema
# and rows as the app login crok. Row security is turned off only inside that
# transaction, for the copy, and forced again before commit. A failure rolls
# back. The database was not changed. This package does not read a restore
# login. crok_restore stays NOLOGIN with no password unless crok update
# rollback armed it for an older package. That arm holds
# /run/crok-update-restore.lock. Doctor and the nightly backup accept the
# armed role only while that lock is held. A lock whose pid is gone is
# stale: the next check disarms the role. The lock file stays until crok
# is running, so every later check still fails while crok is down. The write
# grants stay so a rollback to a package that still loads data as
# crok_restore can be armed by hand. This script does not ssh to the database
# host and does not put a secret on a command line.
# A loopback restore loads crok_next and renames it over crok only after the
# restore check. pg_restore -L runs as the postgres OS user. The list file is
# created by root; mode 0600 is permission denied for that user.
# publish_restore_list opens it to the postgres group, or mode 0644 when that
# user is not on the host. The list is a table of contents, not a password.
# Password files in /run stay mode 0600. Until the check passes the previous
# database is crok_prev. Before the rename, the scratch database gets
# pg_stat_statements and crok_private back
# when the previous database had them, runs the step 3 revoke when
# crok_backup exists, and revokes CREATE on schema public from crok.
# public is not enough: pg_dump exits with "permission denied for schema
# graphile_worker" when that schema is missing. This script does not pass
# --enable-row-security. Remote restore does not drop the database.
set -eu
ENV=/etc/crok/crok.env
die() { printf 'crok %s: %s\n' "${op:-backup}" "$*" >&2; exit 1; }
# Second line is the deploy failure Admin hit. Every refusal prints it.
fail_backup() {
  printf 'crok backup: %s\n' "$*" >&2
  printf 'crok backup: refusing to dump. pg_dump as crok fails with "query would be affected by row-level security policy" or, with row security enabled, writes ai_* tables with zero rows. Nightly crok-backup and crok update stop here so a backup cannot drop those rows.\n' >&2
  exit 1
}
# Leftover crok_backup writes are the transition state. The package already on
# the host still requires them, so a hard failure here would block crok update.
warn_backup() {
  printf 'crok backup: %s\n' "$*" >&2
}
pgu() { runuser -u postgres -- "$@"; }
pgpass=""
backup_pgpass=""
restore_arm_excused=0
restore_list=""
restore_toc=""
restore_sql=""
restore_sql_filtered=""
restore_sql_ready=""
# Overrides exist only when tests source this file. A production run ignores them
# so env.d cannot point the backup at another binary or another credential file.
if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
  NODE_BIN=${CROK_NODE_BIN:-/opt/crok/bin/crok-node}
  PGPASS_JS=${CROK_PGPASS_JS:-/opt/crok/lib/pgpass-from-url.mjs}
  BACKUP_URL_FILE=${CROK_BACKUP_URL_FILE:-/etc/crok/backup.url}
else
  NODE_BIN=/opt/crok/bin/crok-node
  PGPASS_JS=/opt/crok/lib/pgpass-from-url.mjs
  BACKUP_URL_FILE=/etc/crok/backup.url
fi
# Local dumps never create a pgpass file. A failing "[ -n ] && rm" is the last
# command of this EXIT trap, and dash set -e then turns a good dump into exit 1.
cleanup() {
  if [ -n "${pgpass:-}" ]; then
    rm -f "$pgpass"
  fi
  if [ -n "${backup_pgpass:-}" ]; then
    rm -f "$backup_pgpass"
  fi
  if [ -n "${restore_list:-}" ]; then
    rm -f "$restore_list"
  fi
  if [ -n "${restore_toc:-}" ]; then
    rm -f "$restore_toc"
  fi
  if [ -n "${restore_sql:-}" ]; then
    rm -f "$restore_sql"
  fi
  if [ -n "${restore_sql_filtered:-}" ]; then
    rm -f "$restore_sql_filtered"
  fi
  if [ -n "${restore_sql_ready:-}" ]; then
    rm -f "$restore_sql_ready"
  fi
  if [ -n "${restore_schema_file:-}" ]; then
    rm -f "$restore_schema_file"
  fi
}
# Test runs pass a private directory. Production always uses /run, so a
# value in the environment cannot move these files.
secret_run_dir() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ] || [ "${CROK_UPDATE_LIB:-0}" = 1 ]; then
    if [ -n "${CROK_SECRET_RUN:-}" ]; then
      printf '%s\n' "$CROK_SECRET_RUN"
      return 0
    fi
  fi
  printf '%s\n' /run
}
secret_proc_root() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ] || [ "${CROK_UPDATE_LIB:-0}" = 1 ]; then
    if [ -n "${CROK_SECRET_PROC:-}" ]; then
      printf '%s\n' "$CROK_SECRET_PROC"
      return 0
    fi
  fi
  printf '%s\n' /proc
}
# 0 when the file is open, or when the scan cannot be trusted. A caller
# then leaves the file in place.
secret_file_is_open() {
  sweep_target=$1
  sweep_proc=$(secret_proc_root)
  [ -d "$sweep_proc" ] || return 0
  sweep_saw=0
  for sweep_dir in "$sweep_proc"/[0-9]*; do
    [ -d "$sweep_dir/fd" ] || continue
    if ! ls "$sweep_dir/fd" >/dev/null 2>&1; then
      return 0
    fi
    sweep_saw=1
    for sweep_fd in "$sweep_dir"/fd/*; do
      [ -L "$sweep_fd" ] || continue
      sweep_link=$(readlink "$sweep_fd" 2>/dev/null || true)
      if [ "$sweep_link" = "$sweep_target" ]; then
        return 0
      fi
    done
  done
  [ "$sweep_saw" = 1 ] || return 0
  return 1
}
# Dead-pid files from a killed backup or update. A live pid keeps its file.
# The pid is the component before mktemp's suffix, so crok-backup-pgpass.<pid>.*
# is not read as a pid of "backup-pgpass". A name with no pid (the previous
# mktemp shape) is removed only when no process has it open.
sweep_stale_secret_files() {
  sweep_run=$(secret_run_dir)
  [ -d "$sweep_run" ] || return 0
  for sweep_f in \
    "$sweep_run"/crok-pgpass.* \
    "$sweep_run"/crok-private.* \
    "$sweep_run"/crok-backup-pgpass.* \
    "$sweep_run"/crok-restore-pgpass.* \
    "$sweep_run"/crok-restore-secret.* \
    "$sweep_run"/crok-restore-sql.* \
    "$sweep_run"/crok-restore-toc.* \
    "$sweep_run"/crok-restore-list.* \
    "$sweep_run"/crok-restore-schemas.*
  do
    [ -f "$sweep_f" ] || continue
    case " ${pgpass:-} ${backup_pgpass:-} ${restore_pgpass:-} ${restore_list:-} ${restore_toc:-} ${restore_sql:-} ${restore_sql_filtered:-} ${restore_sql_ready:-} ${restore_schema_file:-} ${RESTORE_SECRET:-} ${RESTORE_DB_FILE:-} ${RESTORE_CA_FILE:-} " in
      *" $sweep_f "*) continue ;;
    esac
    sweep_base=$(basename "$sweep_f")
    sweep_rest=${sweep_base%.*}
    sweep_pid=${sweep_rest##*.}
    case "$sweep_pid" in
      ""|*[!0-9]*)
        if secret_file_is_open "$sweep_f"; then
          continue
        fi
        rm -f "$sweep_f"
        ;;
      *)
        if kill -0 "$sweep_pid" 2>/dev/null; then
          continue
        fi
        rm -f "$sweep_f"
        ;;
    esac
  done
  return 0
}
load_remote() {
  [ "$remote" = 1 ] || return 0
  if [ -n "$pgpass" ]; then return 0; fi
  [ -x "$NODE_BIN" ] || die "bundled node is missing; cannot read a remote DATABASE_URL."
  [ -f "$PGPASS_JS" ] || die "missing $PGPASS_JS."
  pgpass=$(mktemp "$(secret_run_dir)/crok-pgpass.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$pgpass"
  eval "$("$NODE_BIN" "$PGPASS_JS" "$pgpass")"
  chmod 600 "$pgpass"
  if [ -z "${PGSSLROOTCERT:-}" ]; then
    if [ -n "${CROK_DB_CA:-}" ]; then PGSSLROOTCERT=$CROK_DB_CA
    elif [ -r /etc/crok/postgres-ca.crt ]; then PGSSLROOTCERT=/etc/crok/postgres-ca.crt
    fi
  fi
}
# The backup login is not the app login. Checked on every dump, restore, and
# `backup.sh check`, including when the password file was already built.
backup_url_guards() {
  if [ -n "${CROK_BACKUP_URL:-}" ]; then
    fail_backup "CROK_BACKUP_URL is set. The backup password must not be in the environment. env.d is loaded into the app, and that would let crok connect as a role that bypasses shop isolation. Use $BACKUP_URL_FILE only."
  fi
  case "$BACKUP_URL_FILE" in
    /etc/crok/env.d/*)
      fail_backup "$BACKUP_URL_FILE is under env.d. The app would load it. Keep the backup login in /etc/crok/backup.url."
      ;;
  esac
  [ -f "$BACKUP_URL_FILE" ] || fail_backup "missing $BACKUP_URL_FILE. On a remote database, create role crok_backup with BYPASSRLS on the database host and store that login here, mode 600, owner root. See docs/self-host-prod.md."
  mode=$(stat -c %a "$BACKUP_URL_FILE")
  case "$mode" in
    600|400) ;;
    *) fail_backup "$BACKUP_URL_FILE is mode $mode. It must be 600 (or 400) so the crok service user cannot read the backup password." ;;
  esac
  if [ "$(id -u)" = 0 ]; then
    owner=$(stat -c %u "$BACKUP_URL_FILE")
    [ "$owner" = 0 ] || fail_backup "$BACKUP_URL_FILE must be owned by root."
  fi
}
load_backup_login() {
  [ "$remote" = 1 ] || return 0
  backup_url_guards
  if [ -n "$backup_pgpass" ]; then return 0; fi
  [ -x "$NODE_BIN" ] || die "bundled node is missing; cannot read the backup login."
  [ -f "$PGPASS_JS" ] || die "missing $PGPASS_JS."
  backup_pgpass=$(mktemp "$(secret_run_dir)/crok-backup-pgpass.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$backup_pgpass"
  eval "$("$NODE_BIN" "$PGPASS_JS" --prefix BACKUP_ --url-file "$BACKUP_URL_FILE" "$backup_pgpass")"
  chmod 600 "$backup_pgpass"
  if [ "${BACKUP_PGUSER:-}" != crok_backup ]; then
    fail_backup "backup login is ${BACKUP_PGUSER:-empty}, not crok_backup. Do not point backup.url at crok or at the postgres superuser."
  fi
  if [ "${BACKUP_PGHOST:-}" != "${PGHOST:-}" ] || [ "${BACKUP_PGPORT:-}" != "${PGPORT:-}" ] || [ "${BACKUP_PGDATABASE:-}" != "${PGDATABASE:-}" ]; then
    fail_backup "backup.url targets ${BACKUP_PGHOST:-?}:${BACKUP_PGPORT:-?}/${BACKUP_PGDATABASE:-?} but DATABASE_URL targets ${PGHOST:-?}:${PGPORT:-?}/${PGDATABASE:-?}. Copy the host, port, and database name from DATABASE_URL into backup.url. The check compares those three fields as exact text. crok-db and 192.0.2.33 are not the same host even when the certificate covers both."
  fi
  if [ -z "${BACKUP_PGSSLROOTCERT:-}" ]; then
    BACKUP_PGSSLROOTCERT=${PGSSLROOTCERT:-}
  fi
}
# This package loads rows as crok, so its own restore does not require
# crok_restore to be armed. Doctor and the nightly backup still require the
# unarmed shape. A live crok update may hold the restore lock while it rolls
# back to an older package; that window is the only time an armed role passes
# this check. Tests set the lock path when they source the file. A production
# run always uses /run.
restore_lock_path() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    printf '%s\n' "${CROK_UPDATE_RESTORE_LOCK:-}"
    return 0
  fi
  printf '%s\n' /run/crok-update-restore.lock
}
unarmed_restore_url() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ] && [ -n "${CROK_UPDATE_RESTORE_LOCK:-}" ] && [ -n "${CROK_RESTORE_URL_FILE:-}" ]; then
    printf '%s\n' "$CROK_RESTORE_URL_FILE"
    return 0
  fi
  printf '%s\n' /run/crok-restore.url
}
restore_lock_pid() {
  lock=$1
  [ -n "$lock" ] && [ -f "$lock" ] || return 1
  pid=$(awk 'NR==1 { print $1; exit }' "$lock" 2>/dev/null || true)
  case "$pid" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$pid"
}
# 0 when a live update holds the lock and its pid is still running.
update_owns_restore_arm() {
  lock=$(restore_lock_path)
  [ -n "$lock" ] && [ -f "$lock" ] || return 1
  pid=$(restore_lock_pid "$lock") || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  if flock -n "$lock" true; then
    return 1
  fi
  return 0
}
# 0 when the lock file is left over: nobody holds it, and the pid is dead
# or missing. A live pid that has not taken the lock yet is the update
# starting, so that file is not stale and is not removed.
restore_arm_is_stale() {
  lock=$(restore_lock_path)
  [ -n "$lock" ] && [ -e "$lock" ] || return 1
  if ! flock -n "$lock" true; then
    return 1
  fi
  pid=$(restore_lock_pid "$lock" || true)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    return 1
  fi
  return 0
}
# Names from /var/lib/crok/releases/last. The file is not sourced.
interrupted_rollback_message() {
  installed=$(dpkg-query -W -f='${Version}' crok 2>/dev/null || true)
  [ -n "$installed" ] || installed="unknown"
  rel=/var/lib/crok/releases
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    rel=${CROK_RELEASES_DIR:-}
  fi
  from="unknown"
  to="unknown"
  backup="unknown"
  if [ -n "$rel" ] && [ -f "$rel/last" ]; then
    from=$(awk -F= '$1 == "FROM" { print substr($0, index($0, "=") + 1); exit }' "$rel/last")
    to=$(awk -F= '$1 == "TO" { print substr($0, index($0, "=") + 1); exit }' "$rel/last")
    backup=$(awk -F= '$1 == "PRE_BACKUP" { print substr($0, index($0, "=") + 1); exit }' "$rel/last")
  fi
  [ -n "$from" ] || from="unknown"
  [ -n "$to" ] || to="unknown"
  [ -n "$backup" ] || backup="unknown"
  lock_state=""
  lock=$(restore_lock_path)
  if [ -n "$lock" ] && [ -f "$lock" ]; then
    lock_state=$(awk 'NR==1 { print $2; exit }' "$lock" 2>/dev/null || true)
  fi
  if [ "$lock_state" = restored ]; then
    printf '%s' "A crok update rollback was interrupted after pg_restore finished. crok is down. Installed package: ${installed}. Last update record: from ${from} to ${to}. Pre-update backup: ${backup}. The database is the restored pre-update copy. The restart after that restore did not succeed. Next: sudo crok update rollback --yes"
    return 0
  fi
  printf '%s' "A crok update rollback was interrupted. crok is down. Installed package: ${installed}. Last update record: from ${from} to ${to}. Pre-update backup: ${backup}. The database may still be the unrestored post-migration database from ${to}, because this lock is held only while rollback arms and restores, and CROK restarts only after that. Next: sudo crok update rollback --yes"
}
# 0 when the role cannot log in and has no password. A missing
# crok_role_password_set, or any other read error, is not this state:
# the caller still tries to disarm.
restore_role_is_quiet() {
  login=$(psql_backup -c "SELECT rolcanlogin::text FROM pg_roles WHERE rolname = 'crok_restore'" 2>&1) || return 1
  login=$(printf '%s' "$login" | tr -d '[:space:]')
  [ "$login" = false ] || return 1
  pwset=$(psql_backup -c "SELECT crok_private.crok_role_password_set('crok_restore')::text" 2>&1) || return 1
  pwset=$(printf '%s' "$pwset" | tr -d '[:space:]')
  [ "$pwset" = false ]
}
# Called only for a stale lock. A stale lock is not a held flock: the next
# update can take it, and crok restore does not wait on it. On success the
# url file is removed. The lock stays until the caller sees that crok is
# running, so a later doctor still reports the interrupted rollback while
# crok is down. If the disarm SQL fails, the lock stays too.
clear_stale_restore_arm() {
  err=$(psql_backup -c "SELECT crok_private.crok_restore_disarm()" 2>&1) || {
    case "$err" in
      *permission*denied*)
        fail_backup "a previous crok update left crok_restore armed, and crok_backup was denied crok_private.crok_restore_disarm (permission denied). Grant EXECUTE to crok_backup with step 3 in docs/self-host-prod.md. The lock stays so the next doctor or update retries. A stale lock does not block crok restore. $err"
        ;;
      *does*not*exist*)
        fail_backup "a previous crok update left crok_restore armed, and crok_private.crok_restore_disarm is missing. Run step 3 in docs/self-host-prod.md on the database host. The lock stays so the next doctor or update retries this cleanup. A stale lock does not block crok restore. $err"
        ;;
    esac
    fail_backup "could not disarm a stale crok_restore arm left by a crok update. The lock stays so the next doctor or update retries. A stale lock does not block crok restore. $err"
  }
  rm -f "$(unarmed_restore_url)"
  login=$(psql_backup -c "SELECT rolcanlogin::text FROM pg_roles WHERE rolname = 'crok_restore'" 2>&1) || fail_backup "could not re-read crok_restore after disarming a stale arm."
  login=$(printf '%s' "$login" | tr -d '[:space:]')
  if [ "$login" != false ]; then
    fail_backup "crok_restore can still log in after a stale arm was disarmed. On the database host, as postgres, run: ALTER ROLE crok_restore NOLOGIN PASSWORD NULL;"
  fi
  if pwset=$(psql_backup -c "SELECT crok_private.crok_role_password_set('crok_restore')::text" 2>&1); then
    pwset=$(printf '%s' "$pwset" | tr -d '[:space:]')
    if [ "$pwset" != false ]; then
      fail_backup "crok_restore still has a password after a stale arm was disarmed."
    fi
  else
    case "$pwset" in
      *crok_private*|*crok_role_password_set*) ;;
      *) fail_backup "could not re-read whether crok_restore has a password after a stale arm was disarmed." ;;
    esac
  fi
}
reconcile_restore_arm() {
  restore_arm_excused=0
  if update_owns_restore_arm; then
    restore_arm_excused=1
    return 0
  fi
  if restore_arm_is_stale; then
    # The lock is taken only inside rollback, and CROK is restarted only
    # after that restore. While crok is down the lock stays, so the next
    # doctor still exits 1. It is not a one-shot marker. Disarm still runs
    # on that path, including when the role is already quiet.
    if backup_systemd && ! systemctl is-active --quiet crok; then
      clear_stale_restore_arm
      printf 'crok backup: %s\n' "$(interrupted_rollback_message)" >&2
      exit 1
    fi
    # crok is running (or this host has no systemd). A role that is already
    # NOLOGIN with no password does not need the disarm function. A denied
    # disarm must not leave the lock after a rollback that never armed it.
    if restore_role_is_quiet; then
      rm -f "$(unarmed_restore_url)" "$(restore_lock_path)"
    else
      clear_stale_restore_arm
      rm -f "$(restore_lock_path)"
    fi
  fi
  if update_owns_restore_arm; then
    restore_arm_excused=1
  fi
  return 0
}
check_restore_login() {
  [ "$remote" = 1 ] || return 0
  [ -n "$backup_pgpass" ] || load_backup_login
  reconcile_restore_arm
  attrs=$(psql_backup -c "SELECT rolsuper::text || ' ' || rolbypassrls::text || ' ' || rolcanlogin::text || ' ' || rolinherit::text FROM pg_roles WHERE rolname = 'crok_restore'") || fail_backup "could not read role crok_restore."
  attrs=$(printf '%s' "$attrs" | tr -d '\n\r')
  if [ -z "$attrs" ]; then
    fail_backup "crok_restore is missing. Add that role and its hostssl line for 192.0.2.32/32 before deploying this package. See docs/self-host-prod.md."
  fi
  super=${attrs%% *}
  rest=${attrs#* }
  bypass=${rest%% *}
  rest=${rest#* }
  login=${rest%% *}
  inherit=${rest#* }
  [ "$super" = false ] || fail_backup "crok_restore must not be a superuser (got ${attrs})."
  [ "$bypass" = true ] || fail_backup "crok_restore must have BYPASSRLS so a package that still loads data as this role is not subject to forced row security (got ${attrs}). ALTER ROLE crok_restore BYPASSRLS."
  [ "$inherit" = false ] || fail_backup "crok_restore must be NOINHERIT (got ${attrs}). INHERIT would keep a grant such as pg_read_all_data. ALTER ROLE crok_restore NOINHERIT."
  broad=$(psql_backup -c "SELECT r.rolname FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member WHERE m.rolname = 'crok_restore' AND r.rolname IN ('pg_read_all_data', 'pg_write_all_data') ORDER BY 1") || fail_backup "could not read crok_restore membership in pg_read_all_data or pg_write_all_data."
  if [ -n "$(printf '%s' "$broad" | tr -d '[:space:]')" ]; then
    fail_backup "crok_restore is a member of $(printf '%s' "$broad" | tr '\n' ' '). REVOKE pg_read_all_data and pg_write_all_data from crok_restore."
  fi
  if pwset=$(psql_backup -c "SELECT crok_private.crok_role_password_set('crok_restore')::text" 2>&1); then
    pwset=$(printf '%s' "$pwset" | tr -d '[:space:]')
  else
    case "$pwset" in
      *crok_private*|*crok_role_password_set*)
        warn_backup "crok_private is missing, so this check cannot see whether crok_restore has a password. That is expected before step 3. Create the schema and crok_role_password_set with the revoke, after this package is installed. See docs/self-host-prod.md."
        pwset=unchecked
        ;;
      *)
        fail_backup "could not verify whether crok_restore has a password ($pwset). Run the setup SQL on the database host. This check does not read the password."
        ;;
    esac
  fi
  if [ "${restore_arm_excused:-0}" = 1 ]; then
    return 0
  fi
  [ "$login" = false ] || fail_backup "crok_restore can log in while unarmed. On the database host, as postgres, run: ALTER ROLE crok_restore NOLOGIN PASSWORD NULL;"
  if [ "$pwset" != unchecked ]; then
    [ "$pwset" = false ] || fail_backup "crok_restore has a password while unarmed. On the database host, as postgres, run: ALTER ROLE crok_restore NOLOGIN PASSWORD NULL;"
  fi
}
# Loopback only. Remote pg_hba names the database crok, so a temporary
# database on the server is not reachable from this host, and crok cannot
# create one. Membership of an extension that is not installed is read by
# creating it as the local superuser in crok_ext_members, then dropping that
# database. pg_depend is the list. A failed CREATE EXTENSION is a warning:
# the original database is still untouched because the caller has not
# renamed it yet.
probe_skipped_extension_members() {
  plain_list=$1
  [ "$remote" = 1 ] && return 0
  [ -n "$plain_list" ] || return 0
  installed=$(ext_psql -c "SELECT extname FROM pg_extension") || return 1
  installed_line=$(printf '%s' "$installed" | tr '\n' ' ')
  missing=""
  for ext in $(printf '%s' "$plain_list" | tr ',' ' '); do
    ext=$(printf '%s' "$ext" | tr -d "'")
    case "$ext" in
      "") continue ;;
      *[!a-zA-Z0-9_]*) return 1 ;;
    esac
    case " ${installed_line} " in
      *" ${ext} "*) ;;
      *) missing="${missing} ${ext}" ;;
    esac
  done
  [ -n "$(printf '%s' "$missing" | tr -d '[:space:]')" ] || return 0
  probe_db=crok_ext_members
  pgu "$BIN/dropdb" -p "$PORT" --if-exists "$probe_db" >/dev/null 2>&1 || true
  if ! pgu "$BIN/createdb" -p "$PORT" "$probe_db" >/dev/null; then
    warn_backup "could not create a temporary database to read pg_depend members of a skipped extension. The original database was not changed."
    return 0
  fi
  created_ext=""
  for ext in $missing; do
    if pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d "$probe_db" -c "CREATE EXTENSION IF NOT EXISTS ${ext}" >/dev/null; then
      created_ext="${created_ext} ${ext}"
    else
      warn_backup "could not create extension ${ext} in a temporary database, so its pg_depend members were not listed. After a loopback restore, re-run CREATE EXTENSION and step 3 if that extension should be installed."
    fi
  done
  if [ -z "$(printf '%s' "$created_ext" | tr -d '[:space:]')" ]; then
    pgu "$BIN/dropdb" -p "$PORT" --if-exists "$probe_db" >/dev/null 2>&1 || true
    return 0
  fi
  in_sql=""
  sep=""
  for ext in $created_ext; do
    in_sql="${in_sql}${sep}'${ext}'"
    sep=","
  done
  found=$(pgu "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -p "$PORT" -d "$probe_db" -c "SELECT DISTINCT s.obj FROM (SELECT c.relname AS obj FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_class c ON c.oid = d.objid WHERE d.refclassid = 'pg_extension'::regclass AND d.classid = 'pg_class'::regclass AND e.extname IN (${in_sql}) UNION SELECT p.proname FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_proc p ON p.oid = d.objid WHERE d.refclassid = 'pg_extension'::regclass AND d.classid = 'pg_proc'::regclass AND e.extname IN (${in_sql})) s") || {
    pgu "$BIN/dropdb" -p "$PORT" --if-exists "$probe_db" >/dev/null 2>&1 || true
    return 1
  }
  pgu "$BIN/dropdb" -p "$PORT" --if-exists "$probe_db" >/dev/null 2>&1 || true
  printf '%s\n' "$found"
}
# pg_restore --clean runs as crok. crok cannot DROP crok_private (owned by
# postgres). An efedc9c dump includes that schema. Comment those TOC lines
# out; pg_restore -L skips a line that starts with a semicolon. New dumps
# also pass -N crok_private.
# EXTENSION and COMMENT - EXTENSION lines have no owner in the listing, so
# the last field is the extension name (btree_gist). A single-machine restore
# drops the database, and the gist exclusion constraint needs that extension.
# pg_stat_statements is not trusted: crok cannot CREATE it. The target
# database often does not have it yet (staging restoring a prod dump), so the
# owner query alone leaves the EXTENSION line in. A later ACL line is the
# GRANT on public.pg_stat_statements, and that fails once the extension is
# gone. Skip dump extensions crok cannot create, and skip ACL lines for
# objects that belong to a skipped extension. Membership comes from
# pg_depend. A name prefix is not used: a shop table whose name starts with
# the extension name is not an extension object. When the extension is not
# installed, a loopback restore creates it in a temporary database, reads
# pg_depend there, and drops that database. On a remote restore, also skip
# every other entry crok does not own.
# Loopback pg_restore is `runuser -u postgres`. mktemp is mode 0600 and owned
# by root, so postgres cannot open -L (permission denied). Group-read is
# enough when the postgres user exists. A remote restore runs pg_restore as
# root and can read either mode. This file is not a password.
publish_restore_list() {
  pub_list=$1
  if [ -z "${pub_list:-}" ] || [ ! -f "$pub_list" ]; then
    return 0
  fi
  if id postgres >/dev/null 2>&1 && chgrp postgres "$pub_list" 2>/dev/null; then
    chmod 640 "$pub_list"
    return 0
  fi
  chmod 644 "$pub_list"
}
prepare_restore_list() {
  archive=$1
  raw=$(mktemp "$(secret_run_dir)/crok-restore-toc.$$.XXXXXX" 2>/dev/null || mktemp)
  if ! "$BIN/pg_restore" -l "$archive" > "$raw"; then
    rm -f "$raw"
    die "could not list $archive"
  fi
  if [ "$remote" = 1 ]; then
    load_backup_login
    ext_psql() { psql_backup "$@"; }
  else
    ext_psql() { psql_local "$@"; }
  fi
  owned=$(ext_psql -c "SELECT e.extname FROM pg_extension e JOIN pg_roles r ON r.oid = e.extowner WHERE r.rolname <> 'crok'") || die "could not read extension owners."
  dump_ext=$(awk '/^;/ || $0 ~ /^[[:space:]]*$/ { next } $4 == "EXTENSION" { print $6 }' "$raw")
  in_list=""
  sep=""
  for ext in $dump_ext; do
    case "$ext" in
      "") continue ;;
      *[!a-zA-Z0-9_]*) die "restore list has an unexpected extension name" ;;
    esac
    case ",${in_list}," in
      *,"('${ext}')",*) ;;
      *) in_list="${in_list}${sep}('${ext}')"; sep="," ;;
    esac
  done
  cannot=""
  if [ -n "$in_list" ]; then
    cannot=$(ext_psql -c "SELECT n.ext FROM (VALUES ${in_list}) AS n(ext) WHERE NOT EXISTS (SELECT 1 FROM pg_available_extension_versions v WHERE v.name = n.ext AND v.trusted IS TRUE)") || die "could not tell which extensions in the dump crok can create."
  fi
  plain=""
  sep=""
  for ext in $owned $cannot; do
    case "$ext" in
      "") continue ;;
      *[!a-zA-Z0-9_]*) die "restore list has an unexpected extension name" ;;
    esac
    case ",${plain}," in
      *,"${ext}",*) ;;
      *) plain="${plain}${sep}'${ext}'"; sep="," ;;
    esac
  done
  members=""
  if [ -n "$plain" ]; then
    members=$(ext_psql -c "SELECT DISTINCT s.obj FROM (SELECT c.relname AS obj FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_class c ON c.oid = d.objid WHERE d.refclassid = 'pg_extension'::regclass AND d.classid = 'pg_class'::regclass AND e.extname IN (${plain}) UNION SELECT p.proname FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_proc p ON p.oid = d.objid WHERE d.refclassid = 'pg_extension'::regclass AND d.classid = 'pg_proc'::regclass AND e.extname IN (${plain})) s") || die "could not list objects of extensions crok cannot restore."
    if [ "$remote" != 1 ]; then
      probed=$(probe_skipped_extension_members "$plain") || die "could not list pg_depend members of a skipped extension."
      members=$(printf '%s\n%s\n' "$members" "$probed")
    fi
  fi
  foreign=$(printf '%s\n%s\n' "$owned" "$cannot" | tr '\n' ' ')
  members=$(printf '%s' "$members" | tr '\n' ' ')
  if [ -n "${restore_list:-}" ]; then
    rm -f "$restore_list"
  fi
  restore_list=$(mktemp "$(secret_run_dir)/crok-restore-list.$$.XXXXXX" 2>/dev/null || mktemp)
  if ! awk -v foreign="$foreign" -v members="$members" -v owner_filter="$remote" '
    function ext_of(   i, ext) {
      ext = ""
      if ($4 == "EXTENSION") ext = $6
      else {
        for (i = 1; i <= NF; i++) if ($i == "EXTENSION" && i < NF) { ext = $(i + 1); break }
      } # awk
      return ext
    } # awk
    function object_name(   i, s) {
      if (NF < 7) return ""
      s = $7
      for (i = 8; i < NF; i++) s = s " " $i
      sub(/\(.*/, "", s)
      return s
    } # awk
    function skipped_object(obj,   name) {
      if (obj == "") return 0
      if (obj in member) return 1
      for (name in skip) {
        if (name != "" && obj == name) return 1
      } # awk
      return 0
    } # awk
    BEGIN {
      n = split(foreign, names, /[[:space:]]+/)
      for (i = 1; i <= n; i++) if (names[i] != "") skip[names[i]] = 1
      n = split(members, mnames, /[[:space:]]+/)
      for (i = 1; i <= n; i++) if (mnames[i] != "") member[mnames[i]] = 1
    } # awk
    { line[NR] = $0; nline = NR }
    END {
      for (nr = 1; nr <= nline; nr++) {
        $0 = line[nr]
        drop[nr] = 0
        if ($0 ~ /^;/ || $0 ~ /^[[:space:]]*$/) continue
        ext = ext_of()
        if (ext != "" && (ext in skip)) drop[nr] = 1
        else if (ext == "" && owner_filter == 1 && $NF != "crok") drop[nr] = 1
        for (i = 1; i <= NF; i++) if ($i == "crok_private") drop[nr] = 1
        if (drop[nr] == 0 && ($4 == "TABLE" || $4 == "VIEW" || $4 == "SEQUENCE" || $4 == "FUNCTION" || $4 == "PROCEDURE" || $4 == "AGGREGATE" || $4 == "TYPE" || $4 == "DOMAIN")) {
          tag = $6
          sub(/\(.*/, "", tag)
          if (tag != "" && tag != "-") created[tag] = 1
        }
      } # awk
      for (nr = 1; nr <= nline; nr++) {
        $0 = line[nr]
        if (drop[nr] == 0 && $4 == "ACL") {
          obj = object_name()
          if (skipped_object(obj) && !(obj in created)) drop[nr] = 1
        }
        if (drop[nr]) printf ";%s\n", line[nr]
        else print line[nr]
      } # awk
    } # awk
  ' "$raw" > "$restore_list"; then
    rm -f "$raw" "$restore_list"
    restore_list=""
    die "could not filter the restore list for $archive"
  fi
  publish_restore_list "$restore_list"
  if [ -n "${restore_toc:-}" ]; then
    rm -f "$restore_toc"
  fi
  restore_toc=$raw
}
# Remote libpq settings. dash does not treat ${VAR:+VAR=value} as an assignment,
# so that expansion was executed as a command ("PGSSLROOTCERT=...: not found").
# An empty sslrootcert must not export PGSSLROOTCERT.
pg_env() {
  (
    if [ -n "${pg_call_pass:-}" ]; then
      export PGPASSFILE="$pg_call_pass"
    else
      export PGPASSFILE="${pgpass:-}"
    fi
    export PGSSLMODE="${PGSSLMODE:-}"
    export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}"
    if [ -n "${PGSSLROOTCERT:-}" ]; then
      export PGSSLROOTCERT
    else
      unset PGSSLROOTCERT
    fi
    "$@"
  )
}
# Do not assign pgpass here. A prefix assignment is visible to the TERM trap
# while pg_dump is running, and cleanup would remove the backup password
# file and leave /run/crok-pgpass.<pid>.* behind. pg_call_pass is only the
# password file for this call. The trap still sees the app pgpass global.
pg_as_backup() {
  pg_call_pass=${backup_pgpass:-}
  pg_status=0
  PGSSLMODE=${BACKUP_PGSSLMODE:-require} \
    PGSSLROOTCERT=${BACKUP_PGSSLROOTCERT:-} \
    pg_env "$@" || pg_status=$?
  pg_call_pass=""
  return $pg_status
}
psql_app() {
  pg_env "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -w -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
}
psql_backup() {
  pg_as_backup "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -w -h "$BACKUP_PGHOST" -p "$BACKUP_PGPORT" -U "$BACKUP_PGUSER" -d "$BACKUP_PGDATABASE" "$@"
}
psql_local() {
  pgu "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -p "$PORT" -d crok "$@"
}
# What pg_dump does: row_security off, then read every forced table. Success
# means the current user bypasses row security. Failure with the policy error
# means it does not.
forced_probe=$(cat <<'SQL'
DO $$
DECLARE r record; cnt bigint;
BEGIN
  PERFORM set_config('row_security', 'off', true);
  FOR r IN
    SELECT n.nspname, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname <> 'information_schema'
      AND n.nspname !~ '^pg_'
      AND c.relkind = 'r'
      AND c.relforcerowsecurity
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', r.nspname, r.relname) INTO cnt;
  END LOOP;
END $$;
SQL
)
backup_rls_preflight() {
  # Test-only. A production run executes this file, so CROK_BACKUP_LIB is not 1.
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ] && [ "${CROK_BACKUP_SKIP_PREFLIGHT:-0}" = 1 ]; then
    return 0
  fi
  if [ "$remote" != 1 ]; then
    attrs=$(psql_local -c "SELECT (rolsuper OR rolbypassrls)::text FROM pg_roles WHERE rolname = current_user") || fail_backup "the local dump role could not be read. Local backups run as the postgres OS user, which has to bypass row security."
    attrs=$(printf '%s' "$attrs" | tr -d '[:space:]')
    [ "$attrs" = true ] || fail_backup "the local dump role does not bypass row security (got ${attrs:-nothing}). Local backups must run as the postgres OS user."
    return 0
  fi
  backup_url_guards
  [ -n "$backup_pgpass" ] || load_backup_login
  reconcile_restore_arm
  attrs=$(psql_backup -c "SELECT rolsuper::text || ' ' || rolbypassrls::text || ' ' || rolcanlogin::text FROM pg_roles WHERE rolname = current_user") || fail_backup "could not connect as crok_backup. Create that login on the database host and allow it from this machine in pg_hba.conf (hostssl, the app host only)."
  attrs=$(printf '%s' "$attrs" | tr -d '\n\r')
  [ "$attrs" = "false true true" ] || fail_backup "crok_backup must be a login role with BYPASSRLS and must not be a superuser (got ${attrs:-nothing})."
  if [ -e /etc/crok/restore.url ]; then
    fail_backup "/etc/crok/restore.url exists. The restore password must not be kept on disk. This package loads rows as crok and does not read a restore login. Remove that file."
  fi
  if [ "${restore_arm_excused:-0}" != 1 ] && [ -e "$(unarmed_restore_url)" ]; then
    fail_backup "/run/crok-restore.url exists while crok_restore is unarmed. Remove it, and on the database host run: ALTER ROLE crok_restore NOLOGIN PASSWORD NULL;"
  fi
  mem=$(psql_backup -c "SELECT r.rolname || '>' || m.rolname FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member WHERE (r.rolname IN ('crok_backup', 'crok_restore') AND m.rolname IN ('crok', 'crok_backup', 'crok_restore')) OR (r.rolname = 'crok' AND m.rolname IN ('crok_backup', 'crok_restore'))") || fail_backup "could not read role membership for crok_backup."
  if [ -n "$(printf '%s' "$mem" | tr -d '[:space:]')" ]; then
    fail_backup "crok, crok_backup, and crok_restore must not be members of each other ($(printf '%s' "$mem" | tr '\n' ' ')). GRANT crok_backup TO crok would let the app SET ROLE and bypass shop isolation."
  fi
  # Every schema crok owns, not only public. On PostgreSQL 15+ public is
  # owned by pg_database_owner when crok owns the database. graphile_worker
  # is owned by crok itself. pg_dump fails closed on a schema with no USAGE.
  gap=$(psql_backup -c "SELECT n.nspname FROM pg_namespace n JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND NOT has_schema_privilege(current_user, n.oid, 'USAGE') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_backup schema privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_backup is missing USAGE on schema $(printf '%s' "$gap" | tr '\n' ' '). pg_dump fails with permission denied for schema when this grant is missing. Grant USAGE on every schema crok owns, including graphile_worker, not only public."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind IN ('r', 'p') AND NOT has_table_privilege(current_user, c.oid, 'SELECT') AND NOT EXISTS (SELECT 1 FROM pg_depend xd WHERE xd.classid = 'pg_class'::regclass AND xd.objid = c.oid AND xd.deptype = 'e') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_backup table privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_backup is missing SELECT on tables: $(printf '%s' "$gap" | tr '\n' ' '). Dump needs SELECT on every schema crok owns, not only public. Do not grant INSERT, UPDATE, DELETE, or TRUNCATE."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind IN ('r', 'p') AND (has_table_privilege(current_user, c.oid, 'INSERT') OR has_table_privilege(current_user, c.oid, 'UPDATE') OR has_table_privilege(current_user, c.oid, 'DELETE') OR has_table_privilege(current_user, c.oid, 'TRUNCATE')) ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_backup write privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    warn_backup "crok_backup still has table writes (INSERT, UPDATE, DELETE, or TRUNCATE): $(printf '%s' "$gap" | tr '\n' ' '). Run the revoke now that this package is installed. Do not revoke before crok update: the package already on the host still requires these grants, and revoking first blocks crok update and the nightly backup. The revoke is in docs/self-host-prod.md."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind IN ('v', 'm') AND NOT has_table_privilege(current_user, c.oid, 'SELECT') AND NOT EXISTS (SELECT 1 FROM pg_depend xd WHERE xd.classid = 'pg_class'::regclass AND xd.objid = c.oid AND xd.deptype = 'e') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_backup view privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_backup is missing SELECT on views: $(printf '%s' "$gap" | tr '\n' ' '). GRANT SELECT ON ALL TABLES includes views. pg_dump needs that SELECT in every schema crok owns."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind = 'S' AND (NOT has_sequence_privilege(current_user, c.oid, 'USAGE') OR NOT has_sequence_privilege(current_user, c.oid, 'SELECT')) AND NOT EXISTS (SELECT 1 FROM pg_depend xd WHERE xd.classid = 'pg_class'::regclass AND xd.objid = c.oid AND xd.deptype = 'e') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_backup sequence privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_backup is missing USAGE or SELECT on sequences: $(printf '%s' "$gap" | tr '\n' ' '). Grant USAGE and SELECT on every schema crok owns, not only public. Do not grant UPDATE."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind = 'S' AND has_sequence_privilege(current_user, c.oid, 'UPDATE') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_backup sequence update."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    warn_backup "crok_backup still has sequence UPDATE: $(printf '%s' "$gap" | tr '\n' ' '). Run the revoke now that this package is installed. Do not revoke before crok update. Dump needs USAGE and SELECT only. The revoke is in docs/self-host-prod.md."
  fi
  missing=$(psql_backup -c "WITH schemas AS (SELECT n.oid, n.nspname FROM pg_namespace n JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok'))), need(objtype, priv) AS (VALUES ('r','SELECT'),('S','USAGE'),('S','SELECT')) SELECT s.nspname || ' ' || need.objtype || ' ' || need.priv FROM schemas s CROSS JOIN need WHERE NOT EXISTS (SELECT 1 FROM pg_default_acl d JOIN pg_roles owner ON owner.oid = d.defaclrole JOIN LATERAL aclexplode(d.defaclacl) AS x ON true JOIN pg_roles grantee ON grantee.oid = x.grantee WHERE owner.rolname = 'crok' AND grantee.rolname = 'crok_backup' AND d.defaclobjtype = need.objtype AND x.privilege_type = need.priv AND (d.defaclnamespace = s.oid OR d.defaclnamespace = 0)) ORDER BY 1 LIMIT 8") || fail_backup "could not read default privileges for role crok."
  if [ -n "$(printf '%s' "$missing" | tr -d '[:space:]')" ]; then
    fail_backup "ALTER DEFAULT PRIVILEGES FOR ROLE crok must grant crok_backup SELECT on future tables and USAGE, SELECT on future sequences in every schema crok owns, or globally (missing: $(printf '%s' "$missing" | tr '\n' ' ')). A default that names only public does not cover graphile_worker."
  fi
  gap=$(psql_backup -c "SELECT coalesce(n.nspname, 'global') || ' ' || d.defaclobjtype::text || ' ' || x.privilege_type FROM pg_default_acl d JOIN pg_roles owner ON owner.oid = d.defaclrole JOIN LATERAL aclexplode(d.defaclacl) AS x ON true JOIN pg_roles grantee ON grantee.oid = x.grantee LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace WHERE owner.rolname = 'crok' AND grantee.rolname = 'crok_backup' AND ((d.defaclobjtype = 'r' AND x.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')) OR (d.defaclobjtype = 'S' AND x.privilege_type = 'UPDATE')) ORDER BY 1 LIMIT 8") || fail_backup "could not read write default privileges for crok_backup."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    warn_backup "crok_backup still has write default privileges (found: $(printf '%s' "$gap" | tr '\n' ' ')). Run the revoke now that this package is installed. Do not revoke before crok update. The write grants on crok_restore stay for a package that still loads data as that role. The revoke is in docs/self-host-prod.md."
  fi
  check_restore_login
  conn=$(psql_backup -c "SELECT has_database_privilege('crok_restore', current_database(), 'CONNECT')::text") || fail_backup "could not check crok_restore CONNECT."
  conn=$(printf '%s' "$conn" | tr -d '[:space:]')
  [ "$conn" = true ] || fail_backup "crok_restore is missing CONNECT on this database."
  gap=$(psql_backup -c "SELECT n.nspname FROM pg_namespace n JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND NOT has_schema_privilege('crok_restore', n.oid, 'USAGE') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_restore schema privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_restore is missing USAGE on schema $(printf '%s' "$gap" | tr '\n' ' '). This package loads rows as crok. The grants stay so a rollback to a package that still loads data as crok_restore can be armed by hand."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind IN ('r', 'p') AND (NOT has_table_privilege('crok_restore', c.oid, 'SELECT') OR NOT has_table_privilege('crok_restore', c.oid, 'INSERT') OR NOT has_table_privilege('crok_restore', c.oid, 'UPDATE') OR NOT has_table_privilege('crok_restore', c.oid, 'DELETE') OR NOT has_table_privilege('crok_restore', c.oid, 'TRUNCATE')) AND NOT EXISTS (SELECT 1 FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_roles extowner ON extowner.oid = e.extowner WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND extowner.rolname <> 'crok') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_restore table privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_restore is missing SELECT, INSERT, UPDATE, DELETE, or TRUNCATE on tables: $(printf '%s' "$gap" | tr '\n' ' '). This package loads rows as crok. The grants stay so a rollback to a package that still loads data as crok_restore can be armed by hand. Do not grant them to crok_backup."
  fi
  gap=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')) AND c.relkind = 'S' AND (NOT has_sequence_privilege('crok_restore', c.oid, 'USAGE') OR NOT has_sequence_privilege('crok_restore', c.oid, 'SELECT') OR NOT has_sequence_privilege('crok_restore', c.oid, 'UPDATE')) AND NOT EXISTS (SELECT 1 FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_roles extowner ON extowner.oid = e.extowner WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND extowner.rolname <> 'crok') ORDER BY 1 LIMIT 5") || fail_backup "could not check crok_restore sequence privileges."
  if [ -n "$(printf '%s' "$gap" | tr -d '[:space:]')" ]; then
    fail_backup "crok_restore is missing USAGE, SELECT, or UPDATE on sequences: $(printf '%s' "$gap" | tr '\n' ' '). This package loads rows as crok. The grants stay so a rollback to a package that still loads data as crok_restore can be armed by hand."
  fi
  missing=$(psql_backup -c "WITH schemas AS (SELECT n.oid, n.nspname FROM pg_namespace n JOIN pg_roles owner ON owner.oid = n.nspowner JOIN pg_database d ON d.datname = current_database() JOIN pg_roles dbowner ON dbowner.oid = d.datdba WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND (owner.rolname = 'crok' OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok'))), need(objtype, priv) AS (VALUES ('r','SELECT'),('r','INSERT'),('r','UPDATE'),('r','DELETE'),('r','TRUNCATE'),('S','USAGE'),('S','SELECT'),('S','UPDATE')) SELECT s.nspname || ' ' || need.objtype || ' ' || need.priv FROM schemas s CROSS JOIN need WHERE NOT EXISTS (SELECT 1 FROM pg_default_acl d JOIN pg_roles owner ON owner.oid = d.defaclrole JOIN LATERAL aclexplode(d.defaclacl) AS x ON true JOIN pg_roles grantee ON grantee.oid = x.grantee WHERE owner.rolname = 'crok' AND grantee.rolname = 'crok_restore' AND d.defaclobjtype = need.objtype AND x.privilege_type = need.priv AND (d.defaclnamespace = s.oid OR d.defaclnamespace = 0)) ORDER BY 1 LIMIT 8") || fail_backup "could not read default privileges for crok_restore."
  if [ -n "$(printf '%s' "$missing" | tr -d '[:space:]')" ]; then
    fail_backup "ALTER DEFAULT PRIVILEGES FOR ROLE crok must grant crok_restore write rights on future tables and sequences in every schema crok owns, or globally (missing: $(printf '%s' "$missing" | tr '\n' ' ')). This package loads rows as crok. The grants stay so a rollback to a package that still loads data as crok_restore can be armed by hand."
  fi
  forced=$(psql_backup -c "SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND c.relkind = 'r' AND c.relforcerowsecurity ORDER BY 1") || fail_backup "could not list forced row-security tables."
  if [ -z "$(printf '%s' "$forced" | tr -d '[:space:]')" ]; then
    return 0
  fi
  psql_backup -c "$forced_probe" >/dev/null || fail_backup "crok_backup cannot read forced row-security tables with row_security off ($(printf '%s' "$forced" | tr '\n' ' '))."
  if err=$(psql_app -c "$forced_probe" 2>&1); then
    fail_backup "role crok read forced row-security tables with row_security off ($(printf '%s' "$forced" | tr '\n' ' ')). Shop isolation is off. Do not grant BYPASSRLS or superuser to crok."
  fi
  case "$err" in
    *"row-level security"*) ;;
    *) fail_backup "expected crok to be blocked by row-level security on ($(printf '%s' "$forced" | tr '\n' ' ')) but the error was: $err" ;;
  esac
}

# Apparent size in binary units (3281149 bytes -> "3.1 MiB").
# Block tools on Debian count 512-byte units, so a multi-megabyte dump
# was printed as "(512)". Read the byte length instead.
backup_human_bytes() {
  awk -v n="$1" 'BEGIN {
    n += 0
    if (n < 0) n = 0
    split("B KiB MiB GiB TiB PiB", unit, " ")
    i = 1
    while (i < 6) {
      if (i == 1) {
        if (n < 1024) { printf "%d %s", n, unit[1]; exit }
      } else {
        shown = sprintf("%.1f", n)
        if ((shown + 0) < 1024) { printf "%s %s", shown, unit[i]; exit }
      }
      n /= 1024
      i++
    }
    printf "%.1f %s", n, unit[i]
  }'
  return 0
}
backup_human_size() {
  (
    bytes=$(stat -c %s "$1" 2>/dev/null) || bytes=$(wc -c < "$1")
    backup_human_bytes "$bytes"
  )
}

# Doctor disk tone for the backup filesystem. 70% warns. 90% alarms.
# Alarm makes backup.sh check exit 1 before it prints "backup check ok".
backup_disk_tone() {
  ret_pct=$1
  case "$ret_pct" in
    ""|*[!0-9]*)
      printf '%s\n' ok
      return 0
      ;;
  esac
  if [ "$ret_pct" -ge 90 ]; then
    printf '%s\n' alarm
    return 0
  fi
  if [ "$ret_pct" -ge 70 ]; then
    printf '%s\n' warn
    return 0
  fi
  printf '%s\n' ok
  return 0
}

# Count, total size, and filesystem use of DIR. Warns at 70%. Alarms at 90%.
backup_usage_report() {
  if [ -z "${DIR:-}" ]; then
    DIR=${CROK_BACKUP_DIR:-/var/lib/crok/backups}
  fi
  if ! backup_dir_prepare; then
    printf 'crok backup: alarm: backup dir %s is a symlink\n' "$ret_link" >&2
    return 1
  fi
  ret_count=0
  ret_bytes=0
  if [ -d "$DIR" ]; then
    ret_sizes=$(find "$DIR" -maxdepth 1 -type f -name 'crok-*.dump' -printf '%s\n' 2>/dev/null || true)
    for ret_sz in $ret_sizes; do
      case "$ret_sz" in
        ""|*[!0-9]*) continue ;;
      esac
      ret_count=$((ret_count + 1))
      ret_bytes=$((ret_bytes + ret_sz))
    done
    ret_df=$(df -P "$DIR" 2>/dev/null | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')
  else
    ret_df=""
  fi
  ret_human=$(backup_human_bytes "$ret_bytes")
  case "$ret_df" in
    ""|*[!0-9]*)
      printf 'crok backup: %s dumps, %s bytes, %s, disk unknown\n' "$ret_count" "$ret_bytes" "$ret_human"
      return 0
      ;;
  esac
  printf 'crok backup: %s dumps, %s bytes, %s, disk %s%%\n' "$ret_count" "$ret_bytes" "$ret_human" "$ret_df"
  ret_tone=$(backup_disk_tone "$ret_df")
  if [ "$ret_tone" = alarm ]; then
    printf 'crok backup: alarm: backup disk is %s%% full\n' "$ret_df" >&2
    return 1
  fi
  if [ "$ret_tone" = warn ]; then
    printf 'crok backup: warning: backup disk is %s%% full\n' "$ret_df" >&2
  fi
  return 0
}

# Test overrides apply only when this file is sourced. Production ignores them.
backup_releases_dir() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    printf '%s\n' "${CROK_RELEASES_DIR:-/var/lib/crok/releases}"
  else
    printf '%s\n' /var/lib/crok/releases
  fi
  return 0
}
backup_restore_lock_path() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    printf '%s\n' "${CROK_UPDATE_RESTORE_LOCK:-/run/crok-update-restore.lock}"
  else
    printf '%s\n' /run/crok-update-restore.lock
  fi
  return 0
}
backup_retention_read() {
  if [ "${CROK_BACKUP_KEEP_MIN+x}" = x ]; then
    ret_keep=$CROK_BACKUP_KEEP_MIN
  else
    ret_keep=10
  fi
  if [ "${CROK_BACKUP_KEEP_DAYS+x}" = x ]; then
    ret_days=$CROK_BACKUP_KEEP_DAYS
  else
    ret_days=14
  fi
  case "$ret_keep" in
    ""|*[!0-9]*)
      printf 'crok backup: CROK_BACKUP_KEEP_MIN must be a whole number of at least 1 (got %s)\n' "$ret_keep" >&2
      return 1
      ;;
  esac
  while [ "${ret_keep#0}" != "$ret_keep" ]; do
    ret_keep=${ret_keep#0}
  done
  if [ -z "$ret_keep" ]; then
    printf 'crok backup: CROK_BACKUP_KEEP_MIN must be a whole number of at least 1 (got %s)\n' "${CROK_BACKUP_KEEP_MIN:-}" >&2
    return 1
  fi
  case "$ret_days" in
    ""|0) ret_days=0 ;;
    *[!0-9]*)
      printf 'crok backup: CROK_BACKUP_KEEP_DAYS must be a whole number or empty (got %s)\n' "$ret_days" >&2
      return 1
      ;;
  esac
  # Unset, empty, and 0 leave pre-update group retention off. Those dumps then follow
  # KEEP_MIN and KEEP_DAYS. A whole number of at least 1 is how many pre-update groups to keep.
  # pre-<sha> dumps are not deleted by this count.
  if [ "${CROK_BACKUP_KEEP_DEPLOYS+x}" = x ]; then
    ret_deploys=$CROK_BACKUP_KEEP_DEPLOYS
  else
    ret_deploys=0
  fi
  case "$ret_deploys" in
    ""|0)
      ret_deploys=0
      ;;
    *[!0-9]*)
      printf 'crok backup: CROK_BACKUP_KEEP_DEPLOYS must be a whole number or empty (got %s)\n' "$ret_deploys" >&2
      return 1
      ;;
  esac
  while [ "${ret_deploys#0}" != "$ret_deploys" ]; do
    ret_deploys=${ret_deploys#0}
  done
  if [ -z "$ret_deploys" ]; then
    ret_deploys=0
  fi
  # pre-<sha> dumps: union of younger than KEEP_PRE_DAYS and the newest KEEP_PRE_MIN.
  # Unset days means 7. Empty or 0 disables that age limit. Unset count means 10.
  if [ "${CROK_BACKUP_KEEP_PRE_MIN+x}" = x ]; then
    ret_pre_keep=$CROK_BACKUP_KEEP_PRE_MIN
  else
    ret_pre_keep=10
  fi
  if [ "${CROK_BACKUP_KEEP_PRE_DAYS+x}" = x ]; then
    ret_pre_days=$CROK_BACKUP_KEEP_PRE_DAYS
  else
    ret_pre_days=7
  fi
  case "$ret_pre_keep" in
    ""|*[!0-9]*)
      printf 'crok backup: CROK_BACKUP_KEEP_PRE_MIN must be a whole number of at least 1 (got %s)\n' "$ret_pre_keep" >&2
      return 1
      ;;
  esac
  while [ "${ret_pre_keep#0}" != "$ret_pre_keep" ]; do
    ret_pre_keep=${ret_pre_keep#0}
  done
  if [ -z "$ret_pre_keep" ]; then
    printf 'crok backup: CROK_BACKUP_KEEP_PRE_MIN must be a whole number of at least 1 (got %s)\n' "${CROK_BACKUP_KEEP_PRE_MIN:-}" >&2
    return 1
  fi
  case "$ret_pre_days" in
    ""|0) ret_pre_days=0 ;;
    *[!0-9]*)
      printf 'crok backup: CROK_BACKUP_KEEP_PRE_DAYS must be a whole number or empty (got %s)\n' "$ret_pre_days" >&2
      return 1
      ;;
  esac
  return 0
}
backup_prune_log() {
  ret_human=$(backup_human_bytes "$2")
  if [ "$prune_dry" = 1 ]; then
    ret_verb="dry-run would remove"
  else
    ret_verb="removed"
  fi
  printf 'crok backup: prune %s %s %s bytes %s %s\n' "$ret_verb" "$1" "$2" "$ret_human" "$3" >&2
  if [ "$prune_dry" = 1 ]; then
    return 0
  fi
  ret_rel=$(backup_releases_dir)
  if [ -n "$ret_rel" ] && [ ! -L "$ret_rel" ]; then
    mkdir -p "$ret_rel" 2>/dev/null || true
    printf '%s backup prune: %s %s %s bytes %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ret_verb" "$1" "$2" "$ret_human" "$3" >> "$ret_rel/history" 2>/dev/null || true
  fi
  return 0
}
# Pin a regular crok-*.dump that is the same file as DIR/basename. -ef accepts a
# trailing slash or a ./ prefix. A symlink is not a pin and is not followed.
backup_pin_if_inside() {
  ret_candidate=$1
  if [ -z "$ret_candidate" ]; then
    return 0
  fi
  ret_candidate_base=${ret_candidate##*/}
  case "$ret_candidate_base" in
    *[!A-Za-z0-9._-]*) return 0 ;;
    crok-*.dump) ;;
    *) return 0 ;;
  esac
  ret_pin_path="$DIR/$ret_candidate_base"
  if [ -L "$ret_candidate" ] || [ -L "$ret_pin_path" ]; then
    return 0
  fi
  if [ ! -f "$ret_candidate" ] || [ ! -f "$ret_pin_path" ]; then
    return 0
  fi
  if [ "$ret_pin_path" -ef "$ret_candidate" ]; then
    case "$ret_pins" in
      *"
$ret_pin_path
"*) return 0 ;;
    esac
    ret_pins="$ret_pins
$ret_pin_path
"
  fi
  return 0
}
backup_is_pinned() {
  case "$ret_pins" in
    *"
$1
"*) return 0 ;;
  esac
  return 1
}
backup_sha_ok() {
  ret_sha_base=$1
  ret_sha_side="$DIR/$ret_sha_base.sha256"
  if [ -L "$ret_sha_side" ] || [ ! -f "$ret_sha_side" ]; then
    return 1
  fi
  if [ -L "$DIR/$ret_sha_base" ] || [ ! -f "$DIR/$ret_sha_base" ]; then
    return 1
  fi
  ret_sha_named=$(awk 'NR==1 { print $2 }' "$ret_sha_side" 2>/dev/null || true)
  if [ "$ret_sha_named" != "$ret_sha_base" ]; then
    return 1
  fi
  if ! (cd "$DIR" && sha256sum -c --quiet "$ret_sha_base.sha256" >/dev/null 2>&1); then
    return 1
  fi
  return 0
}
backup_pin_pre_backup() {
  ret_rel=$(backup_releases_dir)
  ret_last="$ret_rel/last"
  if [ -L "$ret_last" ] || [ ! -f "$ret_last" ]; then
    return 0
  fi
  ret_pre=$(sed -n 's/^PRE_BACKUP=//p' "$ret_last" | head -n 1)
  backup_pin_if_inside "$ret_pre"
  return 0
}
# A restore lock, including a pid-only file or a symlink, means a rollback may
# be in progress. Prune deletes nothing. The lock is not opened or followed.
backup_prune_blocked_by_lock() {
  ret_lock=$(backup_restore_lock_path)
  if [ -e "$ret_lock" ] || [ -L "$ret_lock" ]; then
    printf 'crok backup: prune skipped: restore lock %s exists\n' "$ret_lock" >&2
    return 0
  fi
  return 1
}
# Older than N days, by seconds. find -mtime +N is a day later than N.
backup_older_than_days() {
  ret_age_path=$1
  ret_age_days=$2
  ret_age_mtime=$(stat -c %Y "$ret_age_path" 2>/dev/null || true)
  case "$ret_age_mtime" in
    ""|*[!0-9]*) return 1 ;;
  esac
  ret_age_now=$(date +%s)
  ret_age_limit=$((ret_age_days * 86400))
  ret_age_span=$((ret_age_now - ret_age_mtime))
  if [ "$ret_age_span" -gt "$ret_age_limit" ]; then
    return 0
  fi
  return 1
}
# Collapse "." and ".." and a trailing slash without following links. Only the
# finished path is tested with -L, so an ancestor symlink is left alone. A
# symlink that is the backups directory itself fails. DIR is the collapsed path.
backup_dir_prepare() {
  ret_walk=${DIR:-}
  while [ -n "$ret_walk" ] && [ "$ret_walk" != "/" ] && [ "$ret_walk" != "${ret_walk%/}" ]; do
    ret_walk=${ret_walk%/}
  done
  case "$ret_walk" in
    /*) ret_acc=/ ;;
    *) ret_acc= ;;
  esac
  ret_rest=$ret_walk
  case "$ret_rest" in
    /*) ret_rest=${ret_rest#/} ;;
  esac
  while [ -n "$ret_rest" ]; do
    ret_part=${ret_rest%%/*}
    case "$ret_rest" in
      */*) ret_rest=${ret_rest#*/} ;;
      *) ret_rest= ;;
    esac
    case "$ret_part" in
      ""|.)
        continue
        ;;
      ..)
        case "$ret_acc" in
          ""|.)
            ret_acc=..
            ;;
          /)
            ;;
          ..|../*)
            ret_acc="$ret_acc/.."
            ;;
          /*)
            ret_acc=${ret_acc%/*}
            if [ -z "$ret_acc" ]; then
              ret_acc=/
            fi
            ;;
          */*)
            ret_acc=${ret_acc%/*}
            ;;
          *)
            ret_acc=
            ;;
        esac
        continue
        ;;
    esac
    case "$ret_acc" in
      ""|.)
        ret_next=$ret_part
        ;;
      /)
        ret_next="/$ret_part"
        ;;
      *)
        ret_next="$ret_acc/$ret_part"
        ;;
    esac
    ret_acc=$ret_next
  done
  case "$ret_acc" in
    "") DIR=. ;;
    *) DIR=$ret_acc ;;
  esac
  if [ -L "$DIR" ]; then
    ret_link=$DIR
    return 1
  fi
  return 0
}
backup_pin_newest_pre_update() {
  while IFS= read -r ret_line || [ -n "${ret_line:-}" ]; do
    ret_base=${ret_line#*	}
    case "$ret_base" in
      crok-*-pre-update-*.dump|crok-*-pre-update.dump) ;;
      *) continue ;;
    esac
    if backup_sha_ok "$ret_base"; then
      backup_pin_if_inside "$DIR/$ret_base"
      break
    fi
  done < "$ret_listfile"
  return 0
}
backup_prune_one_sidecar() {
  ret_side="$1.sha256"
  ret_side_path="$DIR/$ret_side"
  if [ -L "$ret_side_path" ] || [ ! -f "$ret_side_path" ]; then
    return 0
  fi
  ret_sbytes=$(stat -c %s "$ret_side_path" 2>/dev/null || wc -c < "$ret_side_path")
  if [ "$prune_dry" != 1 ]; then
    rm -f -- "$ret_side_path"
  fi
  backup_prune_log "$ret_side" "$ret_sbytes" "sidecar"
  return 0
}
backup_prune_orphans() {
  ret_orphan_file=$(mktemp "${TMPDIR:-/tmp}/crok-prune-orphan.XXXXXX")
  find "$DIR" -maxdepth 1 -type f -name 'crok-*.dump.sha256' -printf '%f\n' > "$ret_orphan_file" || true
  while IFS= read -r ret_side || [ -n "${ret_side:-}" ]; do
    case "$ret_side" in
      *[!A-Za-z0-9._-]*) continue ;;
      crok-*.dump.sha256) ;;
      *) continue ;;
    esac
    ret_dump=${ret_side%.sha256}
    case "$ret_removed" in
      *"
$ret_dump
"*) continue ;;
    esac
    if [ -f "$DIR/$ret_dump" ] && [ ! -L "$DIR/$ret_dump" ]; then
      continue
    fi
    ret_side_path="$DIR/$ret_side"
    if [ -L "$ret_side_path" ] || [ ! -f "$ret_side_path" ]; then
      continue
    fi
    ret_sbytes=$(stat -c %s "$ret_side_path" 2>/dev/null || wc -c < "$ret_side_path")
    if [ "$prune_dry" != 1 ]; then
      rm -f -- "$ret_side_path"
    fi
    backup_prune_log "$ret_side" "$ret_sbytes" "orphan sidecar"
  done < "$ret_orphan_file"
  rm -f "$ret_orphan_file"
  return 0
}

do_backup() {
  label=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --label) label=$(printf '%s' "$2" | tr -cd 'A-Za-z0-9._-'); shift ;;
      --prune) ;;
      *) die "unknown option $1" ;;
    esac; shift
  done
  load_remote
  if [ "$remote" = 1 ]; then
    load_backup_login
  fi
  backup_rls_preflight
  if id crok >/dev/null 2>&1; then
    install -d -m 750 -o crok -g crok "$DIR"
  else
    install -d -m 700 "$DIR"
  fi
  name="crok-$(date -u +%Y%m%d-%H%M%S)${label:+-$label}.dump"
  tmp="$DIR/.$name.part"
  rm -f "$tmp"
  umask 077
  # postgres can't write into the crok-owned dir: stream through root.
  # Never pass --enable-row-security: that flag makes the dump succeed and
  # writes forced tables with zero rows.
  if [ "$remote" = 1 ]; then
    if ! pg_as_backup "$BIN/pg_dump" -w -h "$BACKUP_PGHOST" -p "$BACKUP_PGPORT" -U "$BACKUP_PGUSER" -d "$BACKUP_PGDATABASE" -Fc -Z 6 -N crok_private > "$tmp"; then
      rm -f "$tmp"; die "pg_dump failed."
    fi
  elif ! pgu "$BIN/pg_dump" -p "$PORT" -d crok -Fc -Z 6 -N crok_private > "$tmp"; then rm -f "$tmp"; die "pg_dump failed."; fi
  "$BIN/pg_restore" -l "$tmp" >/dev/null 2>&1 || { rm -f "$tmp"; die "the dump did not verify (pg_restore -l)."; }
  chmod 600 "$tmp"; mv "$tmp" "$DIR/$name"
  (cd "$DIR" && sha256sum "$name" > "$name.sha256" && chmod 600 "$name.sha256")
  echo "$DIR/$name ($(backup_human_size "$DIR/$name"))"
  # Prune only after this dump verified. --prune is accepted and is not a second pass.
  # Helper requests (crok backup --label, including pre-<sha>) and crok update's
  # pre-update dump both reach this line, so retention runs after a verified dump.
  PRUNE_CREATED="$DIR/$name"
  do_prune
  backup_publish_status || true
  PRUNE_CREATED=
  return 0
}

# Numbers for the helper. No paths, no URLs, and no passwords in the file.
backup_publish_status() {
  pub_st=/var/lib/crok/backup-status.json
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    pub_st=${CROK_BACKUP_STATUS:-}
  fi
  [ -n "${pub_st:-}" ] || return 0
  if [ -z "${DIR:-}" ] || [ ! -d "$DIR" ] || [ -L "$DIR" ]; then
    return 0
  fi
  pub_count=0
  pub_sizes=$(find "$DIR" -maxdepth 1 -type f -name 'crok-*.dump' -printf '%s\n' 2>/dev/null || true)
  for pub_sz in $pub_sizes; do
    case "$pub_sz" in
      ""|*[!0-9]*) continue ;;
    esac
    pub_count=$((pub_count + 1))
  done
  pub_newest=$(find "$DIR" -maxdepth 1 -type f -name 'crok-*.dump' -printf '%T@\t%f\n' 2>/dev/null | sort -nr | head -n 1 | cut -f2- || true)
  pub_size=0
  pub_when=""
  pub_sum=false
  case "${pub_newest:-}" in
    crok-*.dump)
      pub_size=$(stat -c %s "$DIR/$pub_newest" 2>/dev/null || printf '%s' 0)
      case "$pub_size" in
        ""|*[!0-9]*) pub_size=0 ;;
      esac
      pub_rest=${pub_newest#crok-}
      pub_rest=${pub_rest%.dump}
      pub_date=${pub_rest%%-*}
      pub_tail=${pub_rest#*-}
      pub_clock=${pub_tail%%-*}
      pub_when=$(printf '%s%s' "$pub_date" "$pub_clock" | sed -n 's/^\([0-9][0-9][0-9][0-9]\)\([0-9][0-9]\)\([0-9][0-9]\)\([0-9][0-9]\)\([0-9][0-9]\)\([0-9][0-9]\)$/\1-\2-\3T\4:\5:\6Z/p')
      if [ -f "$DIR/$pub_newest.sha256" ] && (cd "$DIR" && sha256sum -c --quiet "$pub_newest.sha256" >/dev/null 2>&1); then
        pub_sum=true
      fi
      ;;
  esac
  pub_df=$(df -P "$DIR" 2>/dev/null | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')
  case "${pub_df:-}" in
    ""|*[!0-9]*) pub_disk=null ;;
    *) pub_disk=$pub_df ;;
  esac
  if [ -n "$pub_when" ]; then
    pub_when_json=\"$pub_when\"
  else
    pub_when_json=null
  fi
  pub_dir=$(dirname "$pub_st")
  mkdir -p "$pub_dir" 2>/dev/null || return 0
  pub_tmp=$(mktemp "$pub_dir/.backup-status.XXXXXX") || return 0
  printf '{"lastAt":%s,"sizeBytes":%s,"checksumOk":%s,"kept":%s,"diskPct":%s}\n' \
    "$pub_when_json" "$pub_size" "$pub_sum" "$pub_count" "$pub_disk" > "$pub_tmp" || { rm -f "$pub_tmp"; return 0; }
  chmod 640 "$pub_tmp" 2>/dev/null || true
  if id crok >/dev/null 2>&1; then
    chown crok:crok "$pub_tmp" 2>/dev/null || true
  fi
  mv -f "$pub_tmp" "$pub_st" || { rm -f "$pub_tmp"; return 0; }
  return 0
}

# 7 to 40 hex digits. Prints nothing. Sets ret_hex to the lowercase form.
backup_hex_ok() {
  ret_hex=$(printf '%s' "$1" | tr 'A-F' 'a-f')
  case "$ret_hex" in
    ""|*[!0-9a-f]*) return 1 ;;
  esac
  ret_hex_len=${#ret_hex}
  if [ "$ret_hex_len" -ge 7 ] && [ "$ret_hex_len" -le 40 ]; then
    return 0
  fi
  return 1
}

# Git sha marked the way package versions carry it: +g<sha> or _g<sha> at the end.
backup_marked_sha() {
  ret_ms_src=$1
  ret_ms_best=""
  case "$ret_ms_src" in
    *_g*)
      ret_ms_rest=${ret_ms_src##*_g}
      if backup_hex_ok "$ret_ms_rest"; then
        ret_ms_best=$ret_hex
      fi
      ;;
  esac
  case "$ret_ms_src" in
    *+g*)
      ret_ms_rest=${ret_ms_src##*+g}
      if backup_hex_ok "$ret_ms_rest"; then
        if [ -z "$ret_ms_best" ] || [ "${#ret_hex}" -lt "${#ret_ms_best}" ]; then
          ret_ms_best=$ret_hex
        fi
      fi
      ;;
  esac
  [ -n "$ret_ms_best" ] || return 1
  printf '%s\n' "$ret_ms_best"
  return 0
}

# Label after crok-YYYYMMDD-HHMMSS-. Names without that stamp use the rest of the basename.
backup_dump_label() {
  ret_dl=${1%.dump}
  case "$ret_dl" in
    crok-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]-*)
      ret_dl=${ret_dl#crok-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]-}
      ;;
    crok-*)
      ret_dl=${ret_dl#crok-}
      ;;
  esac
  printf '%s\n' "$ret_dl"
  return 0
}

# Deploy dumps only. Helper labels are pre-<git sha>. pre-update dumps join that
# group when the version ends in g<sha>. A pre-update with no sha is its own group.
# Empty means this dump is nightly, pre-restore, pre-upgrade, or another label.
backup_deploy_key() {
  ret_dk_label=$(backup_dump_label "$1")
  case "$ret_dk_label" in
    pre-update|pre-update-*)
      if ret_dk_sha=$(backup_marked_sha "$ret_dk_label"); then
        printf 'sha:%s\n' "$ret_dk_sha"
      else
        printf 'label:%s\n' "$ret_dk_label"
      fi
      return 0
      ;;
    pre-*)
      ret_dk_rest=${ret_dk_label#pre-}
      if backup_hex_ok "$ret_dk_rest"; then
        printf 'sha:%s\n' "$ret_hex"
        return 0
      fi
      ;;
  esac
  return 0
}

# Helper pre-<git sha> only. The sha is 7 to 40 hex digits. pre-update,
# pre-restore, pre-upgrade, and a label that is not hex are not this kind.
backup_is_pre_sha_dump() {
  ret_ps_label=$(backup_dump_label "$1")
  case "$ret_ps_label" in
    pre-update|pre-update-*) return 1 ;;
    pre-*)
      ret_ps_rest=${ret_ps_label#pre-}
      if backup_hex_ok "$ret_ps_rest"; then
        return 0
      fi
      ;;
  esac
  return 1
}

# Both keys are sha:<hex>. Equal, or the shorter is a prefix of the longer.
backup_sha_same() {
  case "$1" in
    sha:*) ;;
    *) return 1 ;;
  esac
  case "$2" in
    sha:*) ;;
    *) return 1 ;;
  esac
  ret_sha_a=${1#sha:}
  ret_sha_b=${2#sha:}
  if [ "$ret_sha_a" = "$ret_sha_b" ]; then
    return 0
  fi
  if [ "${#ret_sha_a}" -le "${#ret_sha_b}" ]; then
    ret_sha_short=$ret_sha_a
    ret_sha_long=$ret_sha_b
  else
    ret_sha_short=$ret_sha_b
    ret_sha_long=$ret_sha_a
  fi
  case "$ret_sha_long" in
    "$ret_sha_short"*) return 0 ;;
  esac
  return 1
}

backup_group_lookup() {
  ret_rank=""
  if [ ! -s "${ret_groupfile:-}" ]; then
    return 0
  fi
  while IFS= read -r ret_grow || [ -n "${ret_grow:-}" ]; do
    ret_grank=${ret_grow%%	*}
    ret_gkey=${ret_grow#*	}
    [ -n "$ret_grank" ] || continue
    if [ "$ret_gkey" = "$1" ] || backup_sha_same "$1" "$ret_gkey"; then
      ret_rank=$ret_grank
      return 0
    fi
  done < "$ret_groupfile"
  return 0
}

backup_note_pin_sha() {
  case "$ret_pin_sha_text" in
    *"
$1
"*) return 0 ;;
  esac
  ret_pin_sha_text="$ret_pin_sha_text
$1
"
  return 0
}

backup_note_text_sha() {
  [ -n "$1" ] || return 0
  ret_note_raw=$(printf '%s' "$1" | tr -d '[:space:]')
  if backup_hex_ok "$ret_note_raw"; then
    backup_note_pin_sha "$ret_hex"
  fi
  if ret_note_marked=$(backup_marked_sha "$1"); then
    backup_note_pin_sha "$ret_note_marked"
  fi
  return 0
}

# Tests set CROK_PACKAGE_SHA_FILE. Production reads the package stamp.
backup_package_sha_file() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    if [ -n "${CROK_PACKAGE_SHA_FILE:-}" ]; then
      printf '%s\n' "$CROK_PACKAGE_SHA_FILE"
    fi
    return 0
  fi
  printf '%s\n' /opt/crok/SHA
  return 0
}

# Pin every deploy dump for the running package and for FROM and TO in releases/last.
backup_pin_release_shas() {
  ret_pin_sha_text="
"
  ret_pkg_sha=$(backup_package_sha_file)
  if [ -n "$ret_pkg_sha" ] && [ ! -L "$ret_pkg_sha" ] && [ -f "$ret_pkg_sha" ]; then
    ret_pkg_line=$(head -n 1 "$ret_pkg_sha" 2>/dev/null || true)
    backup_note_text_sha "$ret_pkg_line"
  fi
  ret_rel=$(backup_releases_dir)
  ret_last="$ret_rel/last"
  if [ ! -L "$ret_last" ] && [ -f "$ret_last" ]; then
    ret_from=$(sed -n 's/^FROM=//p' "$ret_last" | head -n 1)
    ret_to=$(sed -n 's/^TO=//p' "$ret_last" | head -n 1)
    backup_note_text_sha "$ret_from"
    backup_note_text_sha "$ret_to"
  fi
  ret_sha_list=$(mktemp "${TMPDIR:-/tmp}/crok-prune-shas.XXXXXX")
  printf '%s\n' "$ret_pin_sha_text" > "$ret_sha_list"
  while IFS= read -r ret_pinsha || [ -n "${ret_pinsha:-}" ]; do
    [ -n "$ret_pinsha" ] || continue
    while IFS= read -r ret_sline || [ -n "${ret_sline:-}" ]; do
      ret_sbase=${ret_sline#*	}
      case "$ret_sbase" in
        *[!A-Za-z0-9._-]*) continue ;;
        crok-*.dump) ;;
        *) continue ;;
      esac
      ret_skey=$(backup_deploy_key "$ret_sbase")
      [ -n "$ret_skey" ] || continue
      if backup_sha_same "$ret_skey" "sha:$ret_pinsha"; then
        backup_pin_if_inside "$DIR/$ret_sbase"
      fi
    done < "$ret_listfile"
  done < "$ret_sha_list"
  rm -f "$ret_sha_list"
  return 0
}

backup_prune_delete() {
  ret_del_base=$1
  ret_del_reason=$2
  ret_del_path="$DIR/$ret_del_base"
  if backup_is_pinned "$ret_del_path"; then
    return 0
  fi
  ret_bytes=$(stat -c %s "$ret_del_path" 2>/dev/null || wc -c < "$ret_del_path")
  if [ "$prune_dry" != 1 ]; then
    rm -f -- "$ret_del_path"
  fi
  backup_prune_log "$ret_del_base" "$ret_bytes" "$ret_del_reason"
  backup_prune_one_sidecar "$ret_del_base"
  ret_removed="$ret_removed
$ret_del_base
"
  return 0
}

# Newest N pre-update groups stay. Older pre-update dumps are removed even inside
# KEEP_DAYS. pre-<sha> dumps are counted so a pre-update for that sha shares the
# rank, and they are not deleted here. Nightly and other labels are not visited.
backup_prune_deploy_groups() {
  ret_groupfile=$(mktemp "${TMPDIR:-/tmp}/crok-prune-groups.XXXXXX")
  : > "$ret_groupfile"
  ret_group_n=0
  while IFS= read -r ret_line || [ -n "${ret_line:-}" ]; do
    ret_base=${ret_line#*	}
    case "$ret_base" in
      *[!A-Za-z0-9._-]*) continue ;;
      crok-*.dump) ;;
      *) continue ;;
    esac
    ret_path="$DIR/$ret_base"
    if [ -L "$ret_path" ] || [ ! -f "$ret_path" ]; then
      continue
    fi
    ret_key=$(backup_deploy_key "$ret_base")
    [ -n "$ret_key" ] || continue
    backup_group_lookup "$ret_key"
    if [ -z "$ret_rank" ]; then
      ret_group_n=$((ret_group_n + 1))
      ret_rank=$ret_group_n
      printf '%s\t%s\n' "$ret_rank" "$ret_key" >> "$ret_groupfile"
    fi
    if [ "$ret_rank" -le "$ret_deploys" ]; then
      continue
    fi
    if backup_is_pre_sha_dump "$ret_base"; then
      continue
    fi
    backup_prune_delete "$ret_base" "beyond newest $ret_deploys deploy groups"
  done < "$ret_listfile"
  rm -f "$ret_groupfile"
  ret_groupfile=""
  return 0
}

# pre-<sha> dumps only. Keep the union of those younger than KEEP_PRE_DAYS and
# the newest KEEP_PRE_MIN. The newest matching dump stays. Names that are not
# this pattern are ignored. A symlink is not removed and is not followed. A
# file whose age cannot be read is not removed. Each removal is logged.
backup_prune_pre_deploys() {
  ret_pre_i=0
  while IFS= read -r ret_line || [ -n "${ret_line:-}" ]; do
    ret_base=${ret_line#*	}
    case "$ret_base" in
      *[!A-Za-z0-9._-]*) continue ;;
      crok-*.dump) ;;
      *) continue ;;
    esac
    if ! backup_is_pre_sha_dump "$ret_base"; then
      continue
    fi
    ret_path="$DIR/$ret_base"
    if [ -L "$ret_path" ] || [ ! -f "$ret_path" ]; then
      continue
    fi
    ret_pre_i=$((ret_pre_i + 1))
    if [ "$ret_pre_i" -eq 1 ]; then
      continue
    fi
    if [ "$ret_pre_i" -le "$ret_pre_keep" ]; then
      continue
    fi
    if [ "$ret_pre_days" -le 0 ]; then
      continue
    fi
    if backup_older_than_days "$ret_path" "$ret_pre_days"; then
      backup_prune_delete "$ret_base" "pre-deploy older than $ret_pre_days days past newest $ret_pre_keep"
    fi
  done < "$ret_listfile"
  return 0
}

do_prune() {
  prune_dry=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) prune_dry=1 ;;
      *) die "unknown option $1" ;;
    esac
    shift
  done
  if [ -z "${DIR:-}" ]; then
    DIR=${CROK_BACKUP_DIR:-/var/lib/crok/backups}
  fi
  if ! backup_dir_prepare; then
    printf 'crok backup: refusing to prune: %s is a symlink\n' "$ret_link" >&2
    return 1
  fi
  if [ ! -d "$DIR" ]; then
    printf 'crok backup: refusing to prune: %s is not a directory\n' "$DIR" >&2
    return 1
  fi
  if backup_prune_blocked_by_lock; then
    return 0
  fi
  backup_retention_read || return 1
  ret_pins="
"
  if [ -n "${PRUNE_CREATED:-}" ]; then
    backup_pin_if_inside "$PRUNE_CREATED"
  fi
  if [ -n "${PRUNE_ALSO:-}" ]; then
    backup_pin_if_inside "$PRUNE_ALSO"
  fi
  backup_pin_pre_backup
  ret_listfile=$(mktemp "${TMPDIR:-/tmp}/crok-prune.XXXXXX")
  find "$DIR" -maxdepth 1 -type f -name 'crok-*.dump' -printf '%T@\t%f\n' | sort -nr > "$ret_listfile" || true
  backup_pin_newest_pre_update
  ret_removed="
"
  if [ "$ret_deploys" -ge 1 ]; then
    backup_pin_release_shas
    backup_prune_deploy_groups
  fi
  ret_i=0
  while IFS= read -r ret_line || [ -n "${ret_line:-}" ]; do
    ret_base=${ret_line#*	}
    case "$ret_base" in
      *[!A-Za-z0-9._-]*) continue ;;
      crok-*.dump) ;;
      *) continue ;;
    esac
    ret_path="$DIR/$ret_base"
    if [ -L "$ret_path" ] || [ ! -f "$ret_path" ]; then
      continue
    fi
    # While KEEP_DEPLOYS is on, pre-update and pre-<sha> dumps do not fill KEEP_MIN.
    # pre-<sha> dumps are kept or removed by KEEP_PRE_DAYS and KEEP_PRE_MIN.
    if [ "$ret_deploys" -ge 1 ]; then
      ret_key=$(backup_deploy_key "$ret_base")
      if [ -n "$ret_key" ]; then
        continue
      fi
    fi
    ret_i=$((ret_i + 1))
    if backup_is_pre_sha_dump "$ret_base"; then
      continue
    fi
    if [ "$ret_i" -le "$ret_keep" ]; then
      continue
    fi
    if [ "$ret_days" -gt 0 ]; then
      if backup_older_than_days "$ret_path" "$ret_days"; then
        ret_reason="older than $ret_days days"
      else
        continue
      fi
    else
      ret_reason="beyond newest $ret_keep"
    fi
    backup_prune_delete "$ret_base" "$ret_reason"
  done < "$ret_listfile"
  backup_prune_pre_deploys
  rm -f "$ret_listfile"
  backup_prune_orphans
  return 0
}

do_list() { ls -1t "$DIR"/crok-*.dump 2>/dev/null | while read -r f; do printf '%s  %s\n' "$(backup_human_size "$f")" "$f"; done; }

# Relations a migration created after this dump are not in the archive, so
# pg_restore --clean leaves them and the next migrate dies with "already
# exists". Drop only a relation crok itself owns (pg_class.relowner) in a
# schema crok owns, and only when its schema and name are absent from the
# unfiltered TOC (restore_toc). pg_restore --clean recreates a kept relation
# under a new oid, so the keep key is the name, not the catalog oid. The TOC
# does not quote names. On a pg_class line (catalog table 1259) the schema
# is the crok-owned name from pg_namespace that is a prefix of the text
# before the trailing owner, not the first word. The relation name is the
# rest of that text, so a space or a semicolon stays inside the name. When
# more than one crok-owned schema is a prefix, the line is ambiguous and
# the restore stops before any drop. The match uses index and substr, never
# a regular expression, so a dot in a schema name is not special. A schema
# crok does not own is skipped.
# A crok-owned schema name that contains a newline or a tab cannot be
# matched, and the restore stops. That text is emitted only as a SQL
# string literal. Drops use format('%I') on the name from pg_class and never
# the TOC text. TABLE DATA lines are catalog table 0 and are not the keep
# list. The owner-filtered restore_list is not the keep list. Extension
# members and crok_private are not dropped. A dependent outside that drop
# set aborts the restore before any drop. An index, a row-security policy,
# or a trigger on one of those tables is dropped with the table. It is not
# a reason to stop, and it does not have to be dropped by hand first.
# A TOC line that is not a comment
# and not "dumpId; catalogTable catalogOid ..." is an error, so a parse
# failure cannot drop every table crok owns.
restore_drop_extra_sql() {
  # list is the unfiltered TOC kept in restore_toc, not the owner-filtered restore_list.
  list=$1
  schema_owner_sql="n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND n.nspname <> 'crok_private' AND (schema_owner.rolname = 'crok' OR (schema_owner.rolname = 'pg_database_owner' AND db_owner.rolname = 'crok'))"
  schema_from_sql="FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_roles schema_owner ON schema_owner.oid = n.nspowner JOIN pg_catalog.pg_database d ON d.datname = current_database() JOIN pg_catalog.pg_roles db_owner ON db_owner.oid = d.datdba"
  bad_names=$(psql_backup -c "SELECT n.nspname ${schema_from_sql} WHERE ${schema_owner_sql} AND n.nspname ~ E'[\n\t]'") || {
    printf 'crok restore: could not read crok-owned schema names. The database was not changed.\n' >&2
    return 1
  }
  if [ -n "$bad_names" ]; then
    printf 'crok restore: a crok-owned schema name contains a newline or a tab, so the restore list cannot be matched. The database was not changed.\n' >&2
    return 1
  fi
  restore_schema_file=$(mktemp "$(secret_run_dir)/crok-restore-schemas.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$restore_schema_file"
  if ! psql_backup -c "SELECT n.nspname ${schema_from_sql} WHERE ${schema_owner_sql}" > "$restore_schema_file"; then
    rm -f "$restore_schema_file"
    restore_schema_file=""
    printf 'crok restore: could not read crok-owned schema names. The database was not changed.\n' >&2
    return 1
  fi
  overlap_mark=${restore_schema_file}.mark
  restore_pairs_rc=0
  pairs=$(awk -v schemafile="$restore_schema_file" -v markfile="$overlap_mark" '
    function lit(s,   q) {
      q = sprintf("%c", 39)
      gsub(q, q q, s)
      return q s q
    }
    BEGIN {
      ns = 0
      while ((getline line < schemafile) > 0) {
        if (line != "") {
          ns++
          schemas[ns] = line
        }
      }
      close(schemafile)
    }
    /^;/ || $0 ~ /^[[:space:]]*$/ { next }
    {
      if (ambiguous) next
      if ($0 !~ /^[0-9]+; [0-9]+ [0-9]+ /) { bad = 1; next }
      if ($2 != "1259") next
      rest = $0
      sub(/^[0-9]+; [0-9]+ [0-9]+ /, "", rest)
      if (rest ~ /^INDEX /) next
      if (rest ~ /^MATERIALIZED VIEW /) desc = "MATERIALIZED VIEW "
      else if (rest ~ /^FOREIGN TABLE /) desc = "FOREIGN TABLE "
      else if (rest ~ /^TABLE /) desc = "TABLE "
      else if (rest ~ /^VIEW /) desc = "VIEW "
      else if (rest ~ /^SEQUENCE /) desc = "SEQUENCE "
      else { bad = 1; next }
      sub("^" desc, "", rest)
      own = match(rest, / [^ ]*$/)
      if (own <= 1) { bad = 1; next }
      body = substr(rest, 1, own - 1)
      namespace = ""
      hits = 0
      for (i = 1; i <= ns; i++) {
        s = schemas[i]
        if (s != "" && index(body, s " ") == 1) {
          hits++
          namespace = s
        }
      }
      if (hits > 1) { ambiguous = 1; next }
      if (hits == 0) next
      tag = substr(body, length(namespace) + 2)
      if (tag == "" || namespace == "-") { bad = 1; next }
      key = namespace SUBSEP tag
      if (seen[key]++) next
      if (n++) printf "),("
      printf "%s,%s", lit(namespace), lit(tag)
    }
    END {
      if (ambiguous) {
        print "overlap" > markfile
        exit 2
      }
      if (bad) exit 1
    }
  ' "$list") || restore_pairs_rc=$?
  if [ -s "$overlap_mark" ]; then
    rm -f "$restore_schema_file" "$overlap_mark"
    restore_schema_file=""
    printf 'crok restore: a restore-list line matches more than one crok-owned schema (names overlap). The database was not changed.\n' >&2
    return 1
  fi
  rm -f "$overlap_mark"
  if [ "$restore_pairs_rc" != 0 ]; then
    rm -f "$restore_schema_file"
    restore_schema_file=""
    return 1
  fi
  rm -f "$restore_schema_file"
  restore_schema_file=""
  if [ -z "$pairs" ]; then
    return 0
  fi
  printf '%s\n' "SET standard_conforming_strings = on;"
  printf '%s\n' "CREATE TEMP TABLE crok_restore_keep (nsp text, rel text) ON COMMIT DROP;"
  printf 'INSERT INTO crok_restore_keep (nsp, rel) VALUES (%s);\n' "$pairs"
  cat <<'SQL'
DO $crok_drop_extra$
DECLARE
  drop_oid oid;
  drop_nsp text;
  drop_rel text;
  drop_kind text;
  outside text;
BEGIN
  CREATE TEMP TABLE crok_restore_drop ON COMMIT DROP AS
  SELECT c.oid, n.nspname, c.relname,
    CASE c.relkind
      WHEN 'r' THEN 'TABLE'
      WHEN 'p' THEN 'TABLE'
      WHEN 'v' THEN 'VIEW'
      WHEN 'm' THEN 'MATERIALIZED VIEW'
      WHEN 'S' THEN 'SEQUENCE'
      WHEN 'f' THEN 'FOREIGN TABLE'
    END AS kind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_roles schema_owner ON schema_owner.oid = n.nspowner
  JOIN pg_catalog.pg_roles rel_owner ON rel_owner.oid = c.relowner
  JOIN pg_catalog.pg_database d ON d.datname = current_database()
  JOIN pg_catalog.pg_roles db_owner ON db_owner.oid = d.datdba
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
    AND n.nspname <> 'information_schema'
    AND n.nspname !~ '^pg_'
    AND n.nspname <> 'crok_private'
    AND rel_owner.rolname = 'crok'
    AND (
      schema_owner.rolname = 'crok'
      OR (schema_owner.rolname = 'pg_database_owner' AND db_owner.rolname = 'crok')
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend ext
      WHERE ext.classid = 'pg_class'::regclass
        AND ext.objid = c.oid
        AND ext.deptype = 'e'
    )
    AND NOT EXISTS (
      SELECT 1 FROM crok_restore_keep k
      WHERE k.nsp = n.nspname AND k.rel = c.relname
    );

  SELECT string_agg(named.name, ', ' ORDER BY named.name)
    INTO outside
  FROM (
    SELECT DISTINCT
      CASE
        WHEN dep.classid = 'pg_rewrite'::regclass THEN (
          SELECT vn.nspname || '.' || vc.relname
          FROM pg_catalog.pg_rewrite rw
          JOIN pg_catalog.pg_class vc ON vc.oid = rw.ev_class
          JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
          WHERE rw.oid = dep.objid
        )
        WHEN dep.classid = 'pg_constraint'::regclass THEN (
          SELECT cn.nspname || '.' || con.conname
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_namespace cn ON cn.oid = con.connamespace
          WHERE con.oid = dep.objid
        )
        WHEN dep.classid = 'pg_attrdef'::regclass THEN (
          SELECT an.nspname || '.' || ac.relname || '.' || att.attname
          FROM pg_catalog.pg_attrdef ad
          JOIN pg_catalog.pg_class ac ON ac.oid = ad.adrelid
          JOIN pg_catalog.pg_namespace an ON an.oid = ac.relnamespace
          JOIN pg_catalog.pg_attribute att
            ON att.attrelid = ad.adrelid AND att.attnum = ad.adnum
          WHERE ad.oid = dep.objid
        )
        WHEN dep.classid = 'pg_class'::regclass THEN (
          SELECT cn.nspname || '.' || cc.relname
          FROM pg_catalog.pg_class cc
          JOIN pg_catalog.pg_namespace cn ON cn.oid = cc.relnamespace
          WHERE cc.oid = dep.objid
        )
        ELSE dep.classid::regclass::text || ' ' || dep.objid::text
      END AS name
    FROM pg_catalog.pg_depend dep
    JOIN crok_restore_drop ds ON ds.oid = dep.refobjid
    WHERE dep.refclassid = 'pg_class'::regclass
      AND dep.deptype = 'n'
      AND NOT (
        (dep.classid = 'pg_class'::regclass AND dep.objid IN (SELECT oid FROM crok_restore_drop))
        OR (dep.classid = 'pg_rewrite'::regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_rewrite rw
          WHERE rw.oid = dep.objid AND rw.ev_class IN (SELECT oid FROM crok_restore_drop)
        ))
        OR (dep.classid = 'pg_constraint'::regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_constraint con
          WHERE con.oid = dep.objid AND con.conrelid IN (SELECT oid FROM crok_restore_drop)
        ))
        OR (dep.classid = 'pg_attrdef'::regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_attrdef ad
          WHERE ad.oid = dep.objid AND ad.adrelid IN (SELECT oid FROM crok_restore_drop)
        ))
        OR (dep.classid = 'pg_policy'::regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_policy pol
          WHERE pol.oid = dep.objid AND pol.polrelid IN (SELECT oid FROM crok_restore_drop)
        ))
        OR (dep.classid = 'pg_class'::regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_index ix
          JOIN pg_catalog.pg_class ic ON ic.oid = ix.indexrelid
          WHERE ix.indexrelid = dep.objid
            AND ic.relkind = 'i'
            AND ix.indrelid IN (SELECT oid FROM crok_restore_drop)
        ))
        OR (dep.classid = 'pg_trigger'::regclass AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_trigger tg
          WHERE tg.oid = dep.objid AND tg.tgrelid IN (SELECT oid FROM crok_restore_drop)
        ))
      )
  ) named
  WHERE named.name IS NOT NULL;

  IF outside IS NOT NULL THEN
    RAISE EXCEPTION 'restore stopped before changing anything: relations outside that drop depend on a relation this restore would drop: %', outside;
  END IF;

  WHILE EXISTS (SELECT 1 FROM crok_restore_drop) LOOP
    SELECT d.oid, d.nspname, d.relname, d.kind
      INTO drop_oid, drop_nsp, drop_rel, drop_kind
    FROM crok_restore_drop d
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend dep
      WHERE dep.refclassid = 'pg_class'::regclass
        AND dep.refobjid = d.oid
        AND dep.deptype = 'n'
        AND (
          (dep.classid = 'pg_class'::regclass AND dep.objid IN (SELECT oid FROM crok_restore_drop) AND dep.objid <> d.oid)
          OR (dep.classid = 'pg_rewrite'::regclass AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_rewrite rw
            WHERE rw.oid = dep.objid
              AND rw.ev_class IN (SELECT oid FROM crok_restore_drop)
              AND rw.ev_class <> d.oid
          ))
          OR (dep.classid = 'pg_constraint'::regclass AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_constraint con
            WHERE con.oid = dep.objid
              AND con.conrelid IN (SELECT oid FROM crok_restore_drop)
              AND con.conrelid <> d.oid
          ))
          OR (dep.classid = 'pg_attrdef'::regclass AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_attrdef ad
            WHERE ad.oid = dep.objid
              AND ad.adrelid IN (SELECT oid FROM crok_restore_drop)
              AND ad.adrelid <> d.oid
          ))
        )
    )
    ORDER BY CASE d.kind
      WHEN 'VIEW' THEN 1
      WHEN 'MATERIALIZED VIEW' THEN 2
      WHEN 'FOREIGN TABLE' THEN 3
      WHEN 'TABLE' THEN 4
      WHEN 'SEQUENCE' THEN 5
      ELSE 6
    END, d.nspname, d.relname
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'restore stopped before changing anything: the relations this restore would drop depend on each other';
    END IF;
    EXECUTE format('DROP %s IF EXISTS %I.%I', drop_kind, drop_nsp, drop_rel);
    DELETE FROM crok_restore_drop WHERE oid = drop_oid;
  END LOOP;
END
$crok_drop_extra$;
SQL
}
# Remote clean is one transaction on the database pg_hba already allows.
# Sectioned --clean drops tables while foreign keys still exist, because
# those constraints are created in the post-data section. The full archive
# drops in reverse dependency order, so vault_files_pocket_id_fkey is gone
# before the table. psql -1 rolls the whole restore back on any error, so
# the database was not changed. There is no SET ROLE around the copy:
# connecting as crok already owns the objects, and row security is disabled
# only for that copy (see restore-rls.awk). A scratch database would need
# CREATE DATABASE and a second pg_hba name, which this host does not have.
restore_remote_transaction() {
  check_restore_login
  filter=$(dirname "$PGPASS_JS")/restore-rls.awk
  [ -f "$filter" ] || die "missing $filter"
  restore_sql=$(mktemp "$(secret_run_dir)/crok-restore-sql.$$.XXXXXX" 2>/dev/null || mktemp)
  restore_sql_filtered=$(mktemp "$(secret_run_dir)/crok-restore-sql.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$restore_sql" "$restore_sql_filtered"
  if ! "$BIN/pg_restore" -f - -L "$restore_list" --clean --if-exists --no-owner "$file" > "$restore_sql"; then
    die "could not read the backup for restore. The database was not changed."
  fi
  if ! awk -f "$filter" "$restore_sql" > "$restore_sql_filtered"; then
    die "could not prepare the restore script. The database was not changed."
  fi
  if ! extra=$(restore_drop_extra_sql "$restore_toc"); then
    die "could not read relation identities from the restore list. The database was not changed."
  fi
  restore_sql_ready=$(mktemp "$(secret_run_dir)/crok-restore-sql.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$restore_sql_ready"
  {
    printf '%s\n' "$extra"
    cat "$restore_sql_filtered"
  } > "$restore_sql_ready"
  if ! pg_env "$BIN/psql" -X -v ON_ERROR_STOP=1 -1 -w -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" < "$restore_sql_ready" >/dev/null; then
    rm -f "$restore_sql" "$restore_sql_filtered" "$restore_sql_ready"
    restore_sql=""
    restore_sql_filtered=""
    restore_sql_ready=""
    die "restore failed and the database was not changed. Drops, schema, and rows are one transaction, so a foreign key cannot block the drop and a later error rolls every change back. Your previous data is still in place. The pre-restore backup is listed above: sudo crok restore <that file> --yes"
  fi
  rm -f "$restore_sql" "$restore_sql_filtered" "$restore_sql_ready"
  restore_sql=""
  restore_sql_filtered=""
  restore_sql_ready=""
}
create_utf8_database() {
  name=$1
  owner=$2
  if pgu "$BIN/createdb" -p "$PORT" -O "$owner" -E UTF8 --locale=C.UTF-8 -T template0 "$name"; then
    return 0
  fi
  pgu "$BIN/createdb" -p "$PORT" -O "$owner" -E UTF8 --locale=en_US.UTF-8 -T template0 "$name"
}
drop_restore_db() {
  pgu "$BIN/dropdb" -p "$PORT" --if-exists "$1" >/dev/null 2>&1 || true
}
# The dump filter leaves out pg_stat_statements (not trusted, not owned by
# crok) and crok_private (-N, and the list comments it out). Copy those from
# the database we are about to rename aside. Always revoke the CREATE this
# script granted on schema public: crok stays the database owner, so
# pg_database_owner still lets crok migrate create tables.
apply_local_post_restore() {
  if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d crok_next -c "REVOKE CREATE ON SCHEMA public FROM crok, PUBLIC" >/dev/null; then
    printf 'crok restore: could not revoke CREATE on schema public from crok. Database crok was not changed.\n' >&2
    return 1
  fi
  echo "Revoked CREATE on schema public from crok."
  if [ "$had_pgss" = true ]; then
    if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d crok_next -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" >/dev/null 2>&1; then
      printf 'crok restore: could not recreate pg_stat_statements. On the database host, as postgres, run: CREATE EXTENSION IF NOT EXISTS pg_stat_statements; then re-run CREATE EXTENSION and step 3. Database crok was not changed.\n' >&2
      return 1
    fi
  fi
  if [ "$had_password_fn" = true ]; then
    if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d crok_next >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS crok_private;
REVOKE ALL ON SCHEMA crok_private FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crok_backup') THEN
    GRANT USAGE ON SCHEMA crok_private TO crok_backup;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION crok_private.crok_role_password_set(role_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  RETURN EXISTS (SELECT 1 FROM pg_authid WHERE rolname = role_name AND rolpassword IS NOT NULL);
END
$fn$;
REVOKE ALL ON FUNCTION crok_private.crok_role_password_set(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crok_backup') THEN
    GRANT EXECUTE ON FUNCTION crok_private.crok_role_password_set(text) TO crok_backup;
  END IF;
END $$;
SQL
    then
      printf 'crok restore: could not recreate crok_private.crok_role_password_set. Database crok was not changed.\n' >&2
      return 1
    fi
  fi
  if [ "$had_backup_role" = true ]; then
    if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d crok_next >/dev/null <<'SQL'
DO $$
DECLARE s text;
BEGIN
  FOR s IN
    SELECT n.nspname
    FROM pg_namespace n
    JOIN pg_roles owner ON owner.oid = n.nspowner
    JOIN pg_database d ON d.datname = current_database()
    JOIN pg_roles dbowner ON dbowner.oid = d.datdba
    WHERE n.nspname <> 'information_schema'
      AND n.nspname !~ '^pg_'
      AND (
        owner.rolname = 'crok'
        OR (owner.rolname = 'pg_database_owner' AND dbowner.rolname = 'crok')
      )
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA %I FROM crok_backup', s);
    EXECUTE format('REVOKE UPDATE ON ALL SEQUENCES IN SCHEMA %I FROM crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM crok_backup', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE crok IN SCHEMA %I REVOKE UPDATE ON SEQUENCES FROM crok_backup', s);
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES FOR ROLE crok REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM crok_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE crok REVOKE UPDATE ON SEQUENCES FROM crok_backup;
SQL
    then
      printf 'crok restore: could not run the step 3 revoke for crok_backup. Database crok was not changed.\n' >&2
      return 1
    fi
  fi
  return 0
}
# Rename crok out of the way only after crok_next has the restored schema.
# On failure the previous name is put back. doctor, for this script, is the
# same backup check crok doctor runs. The previous database stays until that
# check passes.
restore_local_swap() {
  had_pgss=$(pgu "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -p "$PORT" -d crok -c "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') THEN 'true' ELSE 'false' END" 2>/dev/null) || die "could not read extensions before restore. Database crok was not changed."
  had_pgss=$(printf '%s' "$had_pgss" | tr -d '[:space:]')
  had_password_fn=$(pgu "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -p "$PORT" -d crok -c "SELECT CASE WHEN to_regprocedure('crok_private.crok_role_password_set(text)') IS NOT NULL THEN 'true' ELSE 'false' END") || die "could not read crok_private before restore. Database crok was not changed."
  had_password_fn=$(printf '%s' "$had_password_fn" | tr -d '[:space:]')
  had_backup_role=$(pgu "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -p "$PORT" -d crok -c "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crok_backup') THEN 'true' ELSE 'false' END") || die "could not read roles before restore. Database crok was not changed."
  had_backup_role=$(printf '%s' "$had_backup_role" | tr -d '[:space:]')
  drop_restore_db crok_next
  drop_restore_db crok_prev
  if ! create_utf8_database crok_next crok; then
    die "could not create database crok_next as UTF8 (tried C.UTF-8 and en_US.UTF-8). Database crok was not changed."
  fi
  # CREATE is only so --role=crok can build the scratch schema. apply_local_post_restore revokes it.
  if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d crok_next -c "grant all on schema public to crok" >/dev/null; then
    drop_restore_db crok_next
    die "could not grant schema public on crok_next. Database crok was not changed."
  fi
  if ! pgu "$BIN/pg_restore" -L "$restore_list" -p "$PORT" -d crok_next --section=pre-data --no-owner --role=crok --single-transaction --exit-on-error < "$file"; then
    drop_restore_db crok_next
    die "restore failed while creating schema. Database crok was not changed. If the dump contains pg_stat_statements, re-run CREATE EXTENSION and step 3 after a restore that succeeds."
  fi
  if ! pgu "$BIN/pg_restore" -L "$restore_list" -p "$PORT" -d crok_next --section=data --no-owner --single-transaction --exit-on-error < "$file"; then
    drop_restore_db crok_next
    die "restore failed while loading table data. Database crok was not changed."
  fi
  if ! pgu "$BIN/pg_restore" -L "$restore_list" -p "$PORT" -d crok_next --section=post-data --no-owner --role=crok --single-transaction --exit-on-error < "$file"; then
    drop_restore_db crok_next
    die "restore failed while adding indexes and triggers. Database crok was not changed."
  fi
  tables=$(pgu "$BIN/psql" -X -q -tA -v ON_ERROR_STOP=1 -p "$PORT" -d crok_next -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname <> 'pg_catalog' AND n.nspname <> 'information_schema' AND c.relkind = 'r'") || {
    drop_restore_db crok_next
    die "could not read crok_next. Database crok was not changed."
  }
  tables=$(printf '%s' "$tables" | tr -d '[:space:]')
  if [ -z "$tables" ] || [ "$tables" = 0 ]; then
    drop_restore_db crok_next
    die "restore produced an empty database. Database crok was not changed. If the dump contains pg_stat_statements, re-run CREATE EXTENSION and step 3 after a restore that succeeds."
  fi
  if ! apply_local_post_restore; then
    drop_restore_db crok_next
    die "post-restore steps failed. Database crok was not changed."
  fi
  if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('crok', 'crok_next') AND pid <> pg_backend_pid()"; then
    drop_restore_db crok_next
    die "could not disconnect sessions before replacing crok. Database crok was not changed."
  fi
  if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d postgres -c "ALTER DATABASE crok RENAME TO crok_prev"; then
    drop_restore_db crok_next
    die "could not rename database crok aside. Database crok was not changed."
  fi
  if ! pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d postgres -c "ALTER DATABASE crok_next RENAME TO crok"; then
    pgu "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d postgres -c "ALTER DATABASE crok_prev RENAME TO crok" >/dev/null 2>&1 || true
    drop_restore_db crok_next
    die "could not put the restored database in place. Database crok was not changed."
  fi
  # Subshell so a failing check exits the check, not this script, and the
  # previous database can be renamed back.
  if ! ( backup_rls_preflight ); then
    pgu "$BIN/psql" -X -q -p "$PORT" -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('crok', 'crok_prev') AND pid <> pg_backend_pid()" >/dev/null 2>&1 || true
    pgu "$BIN/psql" -X -q -p "$PORT" -d postgres -c "ALTER DATABASE crok RENAME TO crok_next" >/dev/null 2>&1 || true
    pgu "$BIN/psql" -X -q -p "$PORT" -d postgres -c "ALTER DATABASE crok_prev RENAME TO crok" >/dev/null 2>&1 || true
    drop_restore_db crok_next
    die "restore check failed. The previous database is back in place."
  fi
  drop_restore_db crok_prev
}
restore_database() {
  [ -n "${file:-}" ] || die "no backup file."
  prepare_restore_list "$file"
  if [ "$remote" = 1 ]; then
    restore_remote_transaction
  else
    restore_local_swap
  fi
}

do_restore() {
  file="" yes=0
  while [ $# -gt 0 ]; do
    case "$1" in --yes) yes=1 ;; -*) die "unknown option $1" ;; *) file=$1 ;; esac; shift
  done
  [ -n "$file" ] || die "usage: crok restore FILE --yes   (see: crok backup list)"
  if [ ! -f "$file" ] && [ -f "$DIR/$file" ]; then
    file="$DIR/$file"
  fi
  [ -f "$file" ] || die "no such backup: $file"
  if [ -f "$file.sha256" ]; then
    (cd "$(dirname "$file")" && sha256sum -c --quiet "$(basename "$file").sha256") || die "checksum mismatch for $file."
  fi
  "$BIN/pg_restore" -l "$file" >/dev/null 2>&1 || die "$file is not a readable CROK backup."
  if [ "$yes" != 1 ]; then
    die "this replaces ALL current CROK data with $file. Re-run with --yes to proceed."
  fi
  load_remote
  if [ "$remote" = 1 ]; then
    load_backup_login
  fi
  backup_rls_preflight
  echo "Safety backup of the current database first:"
  # The dump being restored stays, even when this safety backup prunes.
  PRUNE_ALSO=$file
  op=backup; do_backup --label pre-restore; op=restore
  running=0
  if backup_systemd && systemctl is-active --quiet crok; then running=1; systemctl stop crok; fi
  if ! restore_database; then
    die "restore failed. Your previous data is in the pre-restore backup listed above: sudo crok restore <that file> --yes"
  fi
  echo "Restored $file."
  if [ "$running" = 1 ]; then systemctl start crok || die "crok did not start after the restore (journalctl -u crok)."; echo "crok restarted (pending migrations applied)."
  else
    cli=/opt/crok/bin/crok
    if [ "${CROK_BACKUP_LIB:-0}" = 1 ] && [ -n "${CROK_CLI:-}" ]; then
      cli=$CROK_CLI
    fi
    "$cli" migrate || die "migrations failed after the restore."
  fi
}
# Production follows the real service manager. A sourced test never calls
# systemctl on the machine that happens to be running the suite.
backup_systemd() {
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    [ "${CROK_SYSTEMD_STUB:-0}" = 1 ]
    return
  fi
  [ -d /run/systemd/system ]
}

# Read-only. Same crok-owned schema set as restore. Schema B overlaps schema A
# when B starts with A plus a space (strpos = 1). odd and oddsch do not overlap.
# A hit fails backup check and doctor before crok update migrates.
backup_schema_names_overlap() {
  overlap_sql="SELECT a.nspname FROM pg_catalog.pg_namespace a JOIN pg_catalog.pg_namespace b ON b.oid <> a.oid AND strpos(b.nspname, a.nspname || ' ') = 1 JOIN pg_catalog.pg_roles a_owner ON a_owner.oid = a.nspowner JOIN pg_catalog.pg_roles b_owner ON b_owner.oid = b.nspowner JOIN pg_catalog.pg_database d ON d.datname = current_database() JOIN pg_catalog.pg_roles db_owner ON db_owner.oid = d.datdba WHERE a.nspname <> 'information_schema' AND a.nspname !~ '^pg_' AND a.nspname <> 'crok_private' AND b.nspname <> 'information_schema' AND b.nspname !~ '^pg_' AND b.nspname <> 'crok_private' AND (a_owner.rolname = 'crok' OR (a_owner.rolname = 'pg_database_owner' AND db_owner.rolname = 'crok')) AND (b_owner.rolname = 'crok' OR (b_owner.rolname = 'pg_database_owner' AND db_owner.rolname = 'crok')) LIMIT 1"
  overlap_names=""
  overlap_rc=0
  if [ "$remote" = 1 ]; then
    overlap_names=$(psql_backup -c "$overlap_sql") || overlap_rc=$?
  else
    overlap_names=$(psql_local -c "$overlap_sql") || overlap_rc=$?
  fi
  if [ "$overlap_rc" != 0 ]; then
    printf 'crok backup: could not read crok-owned schema names. The database was not changed.\n' >&2
    return 1
  fi
  if [ -n "$(printf '%s' "$overlap_names" | tr -d '[:space:]')" ]; then
    printf 'crok backup: crok-owned schema names overlap (one name starts with another name plus a space). crok update will not migrate. The database was not changed.\n' >&2
    return 1
  fi
  return 0
}

crok_backup_main() {
  cd /tmp
  op=${1:-}
  if [ $# -gt 0 ]; then
    shift
  fi
  # CROK_BACKUP_LIB is set when a test runs this file. Production ignores it,
  # including a remote flag, a binary path, or a credential path from env.d.
  if [ "${CROK_BACKUP_LIB:-0}" != 1 ]; then
    [ "$(id -u)" = 0 ] || die "run as root (sudo)."
    . /opt/crok/lib/load-env.sh
    crok_load_env
  fi
  DIR=${CROK_BACKUP_DIR:-/var/lib/crok/backups}
  # Empty KEEP_DAYS means no age limit. Unset means 14. Unset KEEP_MIN means 10.
  # do_prune reads the same env again so a sourced test does not need this block.
  if [ "${CROK_BACKUP_KEEP_DAYS+x}" = x ]; then
    KEEP_DAYS=$CROK_BACKUP_KEEP_DAYS
  else
    KEEP_DAYS=14
  fi
  if [ "${CROK_BACKUP_KEEP_MIN+x}" = x ]; then
    KEEP_MIN=$CROK_BACKUP_KEEP_MIN
  else
    KEEP_MIN=10
  fi
  if [ "${CROK_BACKUP_LIB:-0}" != 1 ] && [ -f /etc/crok/pg.conf ]; then
    . /etc/crok/pg.conf
  fi
  [ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL isn't set in /etc/crok/env.d/database.env or $ENV."
  remote=0
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ] && [ "${CROK_BACKUP_REMOTE:-}" = 1 ]; then
    remote=1
  else
    case "$DATABASE_URL" in
      *@127.0.0.1:*|*@127.0.0.1/*|*@localhost:*|*@localhost/*|*@\[::1\]:*|*@\[::1\]/*) remote=0 ;;
      *) remote=1 ;;
    esac
  fi
  PORT=${PG_PORT:-$(printf '%s' "$DATABASE_URL" | sed -n 's#.*@[^:/]*:\([0-9]*\)/.*#\1#p')}
  PORT=${PORT:-5432}
  # Client tools from the newest installed PostgreSQL (pg_dump must be >= the server version).
  if [ "${CROK_BACKUP_LIB:-0}" = 1 ] && [ -n "${CROK_PG_BIN:-}" ]; then
    BIN=$CROK_PG_BIN
  else
    BIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n1)
  fi
  [ -n "$BIN" ] && [ -x "$BIN/pg_dump" ] || die "PostgreSQL client tools not found (install postgresql-client-17; pg_dump must be at least the server version)."
  pgpass=""
  backup_pgpass=""
  restore_arm_excused=0
  restore_list=""
  restore_toc=""
  restore_sql=""
  restore_sql_filtered=""
  restore_sql_ready=""
  restore_schema_file=""
  trap cleanup EXIT
  trap 'cleanup || true; exit 1' INT TERM
  sweep_stale_secret_files || true
  case "$op" in
    backup) do_backup "$@" ;;
    restore) do_restore "$@" ;;
    list) do_list ;;
    prune) do_prune "$@" ;;
    check)
      load_remote
      if [ "$remote" = 1 ]; then
        load_backup_login
      fi
      backup_rls_preflight
      if ! backup_schema_names_overlap; then
        exit 1
      fi
      if ! backup_usage_report; then
        exit 1
      fi
      echo "backup check ok"
      ;;
    *) die "usage: backup.sh backup|restore|list|prune|check" ;;
  esac
}

# Tests source this file (CROK_BACKUP_LIB=1, and $0 is the shell) and call
# cleanup / pg_env. Executing the file, including from crok update during a
# test, still runs main. A production run does not set CROK_BACKUP_LIB.
case "$0" in
  *backup.sh) crok_backup_main "$@" ;;
esac
