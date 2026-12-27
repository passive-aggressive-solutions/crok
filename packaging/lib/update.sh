#!/bin/sh
# crok update (installer phase 6): verify -> back up -> migrate -> install -> health check -> roll back.
# Migrations run from the new package BEFORE it is installed, while the current
# version is still serving. A failed migration does not install or restart.
#   update.sh [--deb FILE | --url URL] [--check] [--yes] [--no-rollback] [--timeout SECS]
#   update.sh rollback --yes        reinstall the previous package and restore its pre-update backup
#   update.sh history               past updates (/var/lib/crok/releases/history)
# Source: the signed apt repo when /etc/apt/sources.list.d/crok.sources exists (phase 7;
# apt verifies InRelease against the pinned key), else $CROK_RELEASE_BASE/crok_latest_<arch>.deb (+ .sha256, + .minisig when
# CROK_PUBKEY is set). A local --deb is checked against CROK_DEB_SHA256 when given.
# Kept packages: /var/lib/crok/releases (current + previous, so a rollback needs no network).
set -eu
ENV=/etc/crok/crok.env
# CROK_UPDATE_LIB is how a test sources this file. Production does not set it,
# so a path or a remote flag in the environment cannot move the lock.
if [ "${CROK_UPDATE_LIB:-0}" = 1 ]; then
  REL=${CROK_RELEASES_DIR:-/var/lib/crok/releases}
  LOCK=${CROK_UPDATE_LOCK:-/run/crok-update.lock}
else
  REL=/var/lib/crok/releases
  LOCK=/run/crok-update.lock
fi
die() { printf 'crok update: %s\n' "$*" >&2; rollback_cleanup || true; exit 1; }
say() { printf '==> %s\n' "$*"; }

installed() { dpkg-query -W -f='${Version}' crok 2>/dev/null || true; }
deb_version() { dpkg-deb -f "$1" Version; }
log() { install -d -m 750 "$REL"; printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$REL/history"; }

# History for Diagnostics > Deploys. Never fails the update. Prints an id, or "skip".
DEPLOY_ID=""
BUILD_INFO_FILE=""
deploy_record() {
  rec=${CROK_DEPLOY_RECORD:-/opt/crok/app/scripts/deploy-record.mjs}
  node=${CROK_NODE_BIN:-/opt/crok/bin/crok-node}
  [ -f "$rec" ] || { printf '%s\n' skip; return 0; }
  [ -x "$node" ] || { printf '%s\n' skip; return 0; }
  install -d -m 750 "$REL" >/dev/null 2>&1 || true
  "$node" "$rec" "$@" 2>>"$REL/record.err" || printf '%s\n' skip
}
deploy_capture_info() {
  BUILD_INFO_FILE=$(mktemp)
  if ! dpkg-deb --fsys-tarfile "$1" 2>/dev/null | tar -xO ./opt/crok/build-info.json >"$BUILD_INFO_FILE" 2>/dev/null; then
    printf '%s\n' '{}' >"$BUILD_INFO_FILE"
  fi
  [ -s "$BUILD_INFO_FILE" ] || printf '%s\n' '{}' >"$BUILD_INFO_FILE"
}
# Owner deploy approval. Only when CROK_DEPLOY_APPROVAL_REQUIRED is on (docs/deploy-approvals.md).
# Runs before the backup, the migration and the install, so a refusal changes nothing. Fails closed:
# a missing check script or database refuses. On production it spends the matching approval.
deploy_approval_on() {
  case "$(printf '%s' "${CROK_DEPLOY_APPROVAL_REQUIRED:-}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on) return 0 ;;
    *) return 1 ;;
  esac
}
deploy_approval_gate() {
  deploy_approval_on || return 0
  chk=${CROK_DEPLOY_APPROVAL_CHECK:-/opt/crok/app/scripts/deploy-approval-check.mjs}
  node=${CROK_NODE_BIN:-/opt/crok/bin/crok-node}
  { [ -f "$chk" ] && [ -x "$node" ]; } || die "owner deploy approval is required, but the check is not installed. Nothing was changed."
  approval_info=$(mktemp)
  if ! dpkg-deb --fsys-tarfile "$1" 2>/dev/null | tar -xO ./opt/crok/build-info.json >"$approval_info" 2>/dev/null; then
    printf '%s\n' '{}' >"$approval_info"
  fi
  if ! "$node" "$chk" --build-info "$approval_info" --consume; then
    rm -f "$approval_info"
    die "owner deploy approval refused this package. Nothing was changed."
  fi
  rm -f "$approval_info"
}
deploy_via() {
  if [ "${deb:-}" = /var/lib/crok/incoming/crok.deb ]; then printf '%s\n' gate; else printf '%s\n' manual; fi
}
deploy_start() {
  [ -n "$BUILD_INFO_FILE" ] || return 0
  DEPLOY_ID=$(deploy_record start --build-info "$BUILD_INFO_FILE" --via "$(deploy_via)" --version "${new:-}" --actor "${SUDO_USER:-}")
  DEPLOY_ID=$(printf '%s' "$DEPLOY_ID" | tr -d '[:space:]')
}
# A step recorded after the fact (the dump and the migration run before the deploy row exists) passes
# the real times in DEPLOY_STEP_FROM and DEPLOY_STEP_TO, so Diagnostics draws a bar and not a mark.
deploy_step() {
  [ -n "$DEPLOY_ID" ] || return 0
  case "$DEPLOY_ID" in skip|"") return 0 ;; esac
  _ds_id=$DEPLOY_ID; _ds_name=$1; _ds_status=$2; _ds_line=${3:-}
  set -- step "$_ds_id" "$_ds_name" "$_ds_status"
  [ -z "$_ds_line" ] || set -- "$@" --line "$_ds_line"
  [ -z "${DEPLOY_STEP_FROM:-}" ] || set -- "$@" --started-at "$DEPLOY_STEP_FROM"
  [ -z "${DEPLOY_STEP_TO:-}" ] || set -- "$@" --finished-at "$DEPLOY_STEP_TO"
  deploy_record "$@" >/dev/null || true
}
deploy_now() { date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }
deploy_finish() {
  [ -n "$DEPLOY_ID" ] || return 0
  case "$DEPLOY_ID" in skip|"") return 0 ;; esac
  deploy_record finish "$DEPLOY_ID" "$1" >/dev/null || true
  DEPLOY_ID=""
}
deploy_note() {
  [ -n "${BUILD_INFO_FILE:-}" ] || BUILD_INFO_FILE=/opt/crok/build-info.json
  [ -r "$BUILD_INFO_FILE" ] || return 0
  if [ -n "${3:-}" ]; then
    deploy_record note --result "$1" --build-info "$BUILD_INFO_FILE" --via "$(deploy_via)" --version "${2:-${new:-}}" --actor "${SUDO_USER:-}" --line "$3" >/dev/null || true
  else
    deploy_record note --result "$1" --build-info "$BUILD_INFO_FILE" --via "$(deploy_via)" --version "${2:-${new:-}}" --actor "${SUDO_USER:-}" >/dev/null || true
  fi
}

# App healthy = service active, database reachable, /login answers 2xx/3xx.
healthy() {
  end=$(( $(date +%s) + TIMEOUT ))
  while [ "$(date +%s)" -lt "$end" ]; do
    if { [ ! -d /run/systemd/system ] || systemctl is-active --quiet crok; } &&
       (cd /opt/crok/app && /opt/crok/bin/crok-node scripts/crok-dbcheck.mjs >/dev/null 2>&1) &&
       code=$(/opt/crok/bin/crok-node -e 'const h={};const s=process.env.CROK_INGRESS_SECRET||"";if(s&&s!=="CHANGE_ME")h["X-CROK-Ingress"]=s;fetch(`http://127.0.0.1:${process.env.PORT||3000}/login`,{headers:h,signal:AbortSignal.timeout(5000)}).then(r=>console.log(r.status)).catch(()=>console.log(0))') &&
       case "$code" in 2??|3??) true ;; *) false ;; esac; then
      return 0
    fi
    sleep 3
  done
  return 1
}

# the office container is a separate machine. A locked tank/crok-cubby must not roll back a good app release.
office_health_node() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_NODE_BIN:-}" ]; then
    printf '%s\n' "$CROK_NODE_BIN"
    return 0
  fi
  printf '%s\n' /opt/crok/bin/crok-node
}
office_health_script() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_OFFICE_HEALTH_SCRIPT:-}" ]; then
    printf '%s\n' "$CROK_OFFICE_HEALTH_SCRIPT"
    return 0
  fi
  printf '%s\n' /opt/crok/app/scripts/office-health.mjs
}
warn_office_signer() {
  office_out=$(mktemp) || return 0
  if "$(office_health_node)" "$(office_health_script)" >"$office_out" 2>&1; then
    rm -f "$office_out"
    return 0
  fi
  office_line=$(tr '\n' ' ' < "$office_out" 2>/dev/null | sed 's/  */ /g; s/^ *//; s/ *$//') || office_line=""
  rm -f "$office_out"
  printf '%s\n' \
    "WARNING" \
    "Office signer on the office container is down. This update is still good. CROK was not rolled back." \
    "${office_line:-Office signer on the office container is unreachable.}" \
    "On node2, unlock and mount tank/crok-cubby, then start the container:" \
    "  zfs load-key tank/crok-cubby" \
    "  zfs mount tank/crok-cubby" \
    "  pct start <container-id>" \
    "If the office container is already running, pct reboot <container-id> after the dataset is mounted." >&2
  log "WARN office signer the office container tank/crok-cubby: ${office_line:-unreachable}" || true
  deploy_step office failed "WARNING the office container tank/crok-cubby. ${office_line:-unreachable} On node2: zfs load-key tank/crok-cubby; zfs mount tank/crok-cubby; pct start <container-id>." || true
  return 0
}

# Missing RDP credentials must not roll back a good app release.
windows_signin_node() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_NODE_BIN:-}" ]; then
    printf '%s\n' "$CROK_NODE_BIN"
    return 0
  fi
  printf '%s\n' /opt/crok/bin/crok-node
}
windows_signin_script() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_WINDOWS_SIGNIN_SCRIPT:-}" ]; then
    printf '%s\n' "$CROK_WINDOWS_SIGNIN_SCRIPT"
    return 0
  fi
  printf '%s\n' /opt/crok/app/scripts/windows-signin.mjs
}
warn_windows_signin() {
  windows_out=$(mktemp) || return 0
  if "$(windows_signin_node)" "$(windows_signin_script)" >"$windows_out" 2>&1; then
    rm -f "$windows_out"
    return 0
  fi
  windows_line=$(tr '\n' ' ' < "$windows_out" 2>/dev/null | sed 's/  */ /g; s/^ *//; s/ *$//') || windows_line=""
  rm -f "$windows_out"
  printf '%s\n' \
    "WARNING" \
    "Windows sign-in is not configured. This update is still good. CROK was not rolled back." \
    "${windows_line:-Set GUAC_RDP_USERNAME and GUAC_RDP_PASSWORD. SSO does not use Guacamole database connection 1.}" \
    >&2
  log "WARN windows sign-in: ${windows_line:-missing RDP credentials}" || true
  deploy_step windows failed "WARNING Windows sign-in. ${windows_line:-missing RDP credentials}" || true
  return 0
}

# Keep the running version's package so we can go back. Prefer our cache; else rebuild with dpkg-repack.
keep_current() {
  cur=$(installed); [ -n "$cur" ] || return 0
  f="$REL/crok_${cur}_$arch.deb"
  [ -f "$f" ] && { echo "$f"; return 0; }
  if command -v dpkg-repack >/dev/null 2>&1; then
    (cd "$REL" && dpkg-repack crok >/dev/null 2>&1) && ls "$REL"/crok_"${cur}"_*.deb 2>/dev/null | head -n1 && return 0
  fi
  return 1
}

# Apply the new package's migrations with the current Node, before apt replaces files.
# The running service is not stopped. Non-zero means do not install.
migrate_from_deb() {
  dest=$(mktemp -d)
  dpkg-deb -x "$1" "$dest" || { rm -rf "$dest"; return 1; }
  script="$dest/opt/crok/app/scripts/migrate.mjs"
  if [ ! -f "$script" ]; then
    echo "crok update: package has no migrate script" >&2
    rm -rf "$dest"
    return 1
  fi
  (cd "$dest/opt/crok/app" && /opt/crok/bin/crok-node "$script")
  rc=$?
  rm -rf "$dest"
  return $rc
}

apt_install() {
  cp "$1" /tmp/crok-update.deb; chmod 644 /tmp/crok-update.deb
  # --reinstall is required when --deb --yes installs a package apt does not
  # consider newer (same version, or an older version the operator named).
  extra=""
  [ "${FORCE_REINSTALL:-0}" = 1 ] && extra=--reinstall
  # CROK_UPDATE_OWNS_RESTART=1: postinst skips its upgrade restart of crok, so
  # the restart step below is the only restart of crok in an update.
  DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8 CROK_SKIP_UPGRADE_BACKUP=1 \
    CROK_UPDATE_OWNS_RESTART=1 \
    apt-get install -y -q --allow-downgrades $extra /tmp/crok-update.deb
  rc=$?; rm -f /tmp/crok-update.deb; return $rc
}

# A test can point these at stubs. Production uses the installed paths.
backup_script() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_BACKUP_SH:-}" ]; then
    printf '%s\n' "$CROK_BACKUP_SH"
    return 0
  fi
  printf '%s\n' /opt/crok/lib/backup.sh
}
restore_arm_node() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_NODE_BIN:-}" ]; then
    printf '%s\n' "$CROK_NODE_BIN"
    return 0
  fi
  printf '%s\n' /opt/crok/bin/crok-node
}
restore_arm_script() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_RESTORE_ARM:-}" ]; then
    printf '%s\n' "$CROK_RESTORE_ARM"
    return 0
  fi
  printf '%s\n' /opt/crok/app/scripts/restore-arm.mjs
}
restore_lock_path() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_UPDATE_RESTORE_LOCK:-}" ]; then
    printf '%s\n' "$CROK_UPDATE_RESTORE_LOCK"
    return 0
  fi
  printf '%s\n' /run/crok-update-restore.lock
}
restore_url_path() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ -n "${CROK_RESTORE_URL_FILE:-}" ]; then
    printf '%s\n' "$CROK_RESTORE_URL_FILE"
    return 0
  fi
  printf '%s\n' /run/crok-restore.url
}
update_is_remote() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] && [ "${CROK_BACKUP_REMOTE:-0}" = 1 ]; then
    return 0
  fi
  case "${DATABASE_URL:-}" in
    *@127.0.0.1:*|*@127.0.0.1/*|*@localhost:*|*@localhost/*|*@\[::1\]:*|*@\[::1\]/*|"") return 1 ;;
    *) return 0 ;;
  esac
}
systemd_present() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ]; then
    [ "${CROK_SYSTEMD_STUB:-0}" = 1 ]
    return
  fi
  [ -d /run/systemd/system ]
}
stop_crok() {
  if systemd_present; then
    systemctl stop crok || true
  fi
}
restart_crok() {
  if systemd_present; then
    systemctl restart crok
    return
  fi
  return 0
}
# A stale lock file is not a holder: flock succeeds and this update replaces
# the pid. Only a live flock makes the next update stop.
hold_restore_lock() {
  if [ "${RESTORE_LOCK_HELD:-0}" = 1 ]; then
    return 0
  fi
  lock=$(restore_lock_path)
  install -d -m 755 "$(dirname "$lock")" >/dev/null 2>&1 || true
  exec 8>"$lock"
  flock -n 8 || die "could not lock the restore arm ($lock). Another crok update is holding it."
  printf '%s\n' "$$" >&8
  RESTORE_LOCK_HELD=1
  return 0
}
# Test runs pass a private directory. Production always uses /run, so a
# value in the environment cannot move these files.
secret_run_dir() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] || [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
    if [ -n "${CROK_SECRET_RUN:-}" ]; then
      printf '%s\n' "$CROK_SECRET_RUN"
      return 0
    fi
  fi
  printf '%s\n' /run
}
secret_proc_root() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ] || [ "${CROK_BACKUP_LIB:-0}" = 1 ]; then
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
# Dead-pid files from a killed update or backup. A live pid keeps its file.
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
# A mode-600 file. The path is the only thing that goes on a command line.
# The pid is in the name so the next doctor or update can remove it if this
# process is killed before the trap runs.
write_private() {
  _priv=$(mktemp "$(secret_run_dir)/crok-private.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$_priv"
  printf '%s' "$1" > "$_priv"
  chmod 600 "$_priv"
  printf '%s\n' "$_priv"
}
remove_private_files() {
  rm -f "${RESTORE_SECRET:-}" "${RESTORE_DB_FILE:-}" "${RESTORE_CA_FILE:-}"
  RESTORE_SECRET=""
  RESTORE_DB_FILE=""
  RESTORE_CA_FILE=""
}
# Production uses a transient unit. Tests set CROK_SYSTEMD_RUN_STUB to force
# that path against a systemd-run on PATH. The unit must not receive
# DATABASE_URL through --setenv: systemctl show and the journal would keep it.
use_systemd_arm() {
  if [ "${CROK_UPDATE_LIB:-0}" = 1 ]; then
    [ "${CROK_SYSTEMD_RUN_STUB:-0}" = 1 ]
    return
  fi
  if systemd_present && command -v systemd-run >/dev/null 2>&1; then
    return 0
  fi
  return 1
}
# Password and DATABASE_URL stay in mode-600 files. systemd passes them with
# LoadCredential. The helper reads the password from that credential or from
# stdin. Neither value is an argument, a --setenv, or a variable this script
# exports into the unit.
run_restore_arm() {
  action=$1
  node=$(restore_arm_node)
  script=$(restore_arm_script)
  install -d -m 750 "$REL" >/dev/null 2>&1 || true
  if [ "$action" = arm ] && use_systemd_arm; then
    RESTORE_DB_FILE=$(write_private "$DATABASE_URL")
    if [ -n "${CROK_DB_CA:-}" ]; then
      RESTORE_CA_FILE=$(write_private "$CROK_DB_CA")
      systemd-run --wait --pipe --collect --quiet \
        -p "LoadCredential=crok_restore:${RESTORE_SECRET}" \
        -p "LoadCredential=database_url:${RESTORE_DB_FILE}" \
        -p "LoadCredential=db_ca:${RESTORE_CA_FILE}" \
        "$node" "$script" arm >>"$REL/record.err" 2>&1
    else
      systemd-run --wait --pipe --collect --quiet \
        -p "LoadCredential=crok_restore:${RESTORE_SECRET}" \
        -p "LoadCredential=database_url:${RESTORE_DB_FILE}" \
        "$node" "$script" arm >>"$REL/record.err" 2>&1
    fi
    rc=$?
    rm -f "${RESTORE_DB_FILE:-}" "${RESTORE_CA_FILE:-}"
    RESTORE_DB_FILE=""
    RESTORE_CA_FILE=""
    return $rc
  fi
  if [ "$action" = arm ]; then
    "$node" "$script" arm >>"$REL/record.err" 2>&1
    return
  fi
  "$node" "$script" disarm >>"$REL/record.err" 2>&1
}
# The script on disk is the package apt just installed. 39679b6 and this
# package set restore_expect_armed and call load_restore_login. A package
# that restores as crok has neither, and arming it would block the restore
# when crok_restore_arm is missing or fails.
restore_script_needs_arm() {
  script=$(backup_script)
  [ -f "$script" ] || return 0
  grep -q -e restore_expect_armed -e load_restore_login "$script"
}
arm_restore_for_rollback() {
  update_is_remote || return 0
  hold_restore_lock
  RESTORE_SECRET=$(mktemp "$(secret_run_dir)/crok-restore-secret.$$.XXXXXX" 2>/dev/null || mktemp)
  chmod 600 "$RESTORE_SECRET"
  openssl rand -hex 32 | tr -d '\n\r' > "$RESTORE_SECRET"
  bytes=$(wc -c < "$RESTORE_SECRET" | tr -d ' ')
  if [ "$bytes" -lt 32 ]; then
    rm -f "$RESTORE_SECRET"
    RESTORE_SECRET=""
    rollback_disarm || true
    return 1
  fi
  # Set before the helper returns. A failed arm can leave the role able to
  # log in (the helper disarms after a partial write, and that disarm can
  # fail). The exit path must still call disarm. A rollback that never
  # started the helper leaves this unset and only releases the lock.
  RESTORE_ARM_ATTEMPTED=1
  if ! run_restore_arm arm < "$RESTORE_SECRET"; then
    rm -f "$RESTORE_SECRET"
    RESTORE_SECRET=""
    rollback_disarm || true
    return 1
  fi
  rm -f "$RESTORE_SECRET"
  RESTORE_SECRET=""
  RESTORE_ARMED=1
  return 0
}
# Never exits. die() and the EXIT trap both call this, including when the
# restore failed. A failed disarm is written on the open deploys row. The
# flock is released either way, and the lock file is left only as a stale
# marker (pid, no holder) so the next doctor or update can clear it.
rollback_disarm() {
  remove_private_files
  # Disarm only when this run armed the role or started the arm helper.
  # Holding the lock is not an arm. A rollback that restores as crok still
  # holds the lock so the backup check does not treat the stopped service
  # as an interrupted rollback. Calling disarm there prints a false failure
  # when crok_backup cannot execute the function, and leaves the lock so
  # the next doctor exits 1.
  armed_this_run=0
  if [ "${RESTORE_ARMED:-0}" = 1 ] || [ "${RESTORE_ARM_ATTEMPTED:-0}" = 1 ]; then
    armed_this_run=1
  fi
  if [ "$armed_this_run" != 1 ] && [ "${RESTORE_LOCK_HELD:-0}" != 1 ]; then
    return 0
  fi
  disarm_ok=0
  if [ "$armed_this_run" = 1 ]; then
    disarm_ok=1
    node=$(restore_arm_node)
    script=$(restore_arm_script)
    if [ -x "$node" ] && [ -f "$script" ]; then
      if run_restore_arm disarm; then
        disarm_ok=0
      fi
    fi
  fi
  if [ "${RESTORE_LOCK_HELD:-0}" = 1 ]; then
    flock -u 8 2>/dev/null || true
    # dash applies a redirection on a bare exec to the rest of the shell.
    # Grouping it keeps later errors (DATABASE RESTORE FAILED, this disarm
    # line) on the operator's stderr.
    { exec 8>&-; } 2>/dev/null || true
    RESTORE_LOCK_HELD=0
  fi
  if [ "$disarm_ok" = 0 ]; then
    DISARM_NOTE=""
    if [ "$armed_this_run" = 1 ]; then
      rm -f "$(restore_url_path)"
    fi
    rm -f "$(restore_lock_path)"
  else
    DISARM_NOTE=$DISARM_FAILED_LINE
    printf 'crok update: %s\n' "$DISARM_FAILED_LINE" >&2
    log "$DISARM_FAILED_LINE"
    deploy_step rollback failed "$DISARM_FAILED_LINE"
    # Flock is already released. The file stays so the next check can see a
    # dead pid and disarm. It does not block flock on the next update.
    lock=$(restore_lock_path)
    if [ -n "$lock" ]; then
      printf '%s\n' "$$" > "$lock" 2>/dev/null || true
    fi
  fi
  RESTORE_ARMED=0
  RESTORE_ARM_ATTEMPTED=0
  return 0
}
rollback_cleanup() {
  if [ "${ROLLBACK_SIGNAL:-0}" = 1 ]; then
    return 0
  fi
  rollback_disarm || true
  if [ -n "${work:-}" ]; then
    rm -rf "$work"
  fi
  return 0
}
# Release the flock and leave a dead-pid lock. Doctor exits 1 while crok is
# down and this file exists. Creating it when rollback had not taken it yet
# covers a signal after stop and before the lock was opened. The second field
# "restored" means pg_restore already finished and the restart did not.
rollback_keep_lock() {
  lock_state=${1:-}
  lock=$(restore_lock_path)
  if [ "${RESTORE_LOCK_HELD:-0}" = 1 ]; then
    flock -u 8 2>/dev/null || true
    { exec 8>&-; } 2>/dev/null || true
    RESTORE_LOCK_HELD=0
  fi
  if [ -z "$lock" ]; then
    return 0
  fi
  install -d -m 755 "$(dirname "$lock")" >/dev/null 2>&1 || true
  if [ "$lock_state" = restored ]; then
    printf '%s restored\n' "$$" > "$lock" 2>/dev/null || true
  else
    printf '%s\n' "$$" > "$lock" 2>/dev/null || true
  fi
  return 0
}
# A signal during rollback, before pg_restore has returned, must not restart
# crok and must not drop the lock. The database may still be the post-migration
# copy. The deploy row is failed so it does not stay 'running'. The EXIT trap
# sees ROLLBACK_SIGNAL and does not call rollback_disarm.
rollback_interrupted() {
  ROLLBACK_SIGNAL=1
  rollback_keep_lock || true
  remove_private_files || true
  printf 'crok update: %s\n' "$ROLLBACK_INTERRUPTED_LINE" >&2 || true
  log "$ROLLBACK_INTERRUPTED_LINE" || true
  deploy_step rollback failed "$ROLLBACK_INTERRUPTED_LINE" || true
  deploy_finish failed || true
  return 0
}
# The restore puts the pre-update deploys table back, so finish on the open
# id updates nothing. The note is a new row, which is what a normal rollback
# writes after do_rollback returns.
rollback_record_failed() {
  printf 'crok update: %s\n' "$1" >&2 || true
  log "$1" || true
  deploy_step rollback failed "$1" || true
  deploy_finish failed || true
  deploy_note failed "${new:-}" "$(rollback_note_line "$1")" || true
  return 0
}
# pg_restore already returned 0. The database is the pre-update copy.
# Disarm, then restart. ROLLBACK_SIGNAL is set only after disarm so the EXIT
# trap does not disarm a second time. A failed restart leaves the lock marked
# restored so doctor does not say the database may be post-migration.
rollback_restored() {
  if [ "${ROLLBACK_HEALTH:-0}" = 1 ]; then
    restored_line=$ROLLBACK_HEALTH_LINE
  else
    restored_line=$ROLLBACK_RESTORED_LINE
  fi
  rollback_disarm || true
  ROLLBACK_SIGNAL=1
  remove_private_files || true
  if restart_crok; then
    rollback_record_failed "$restored_line" || true
    return 0
  fi
  rollback_keep_lock restored || true
  rollback_record_failed "$ROLLBACK_RESTORED_DOWN_LINE" || true
  return 0
}
# A TERM delivered only to this shell waits until the foreground command
# exits, then runs this trap. During pg_restore that command is backup.sh.
# signal_status is its exit status, and it has to be read before anything else.
rollback_on_signal() {
  signal_status=$?
  if [ "${RESTORE_RUNNING:-0}" = 1 ] && [ "$signal_status" = 0 ]; then
    RESTORE_FINISHED=1
  fi
  if [ "${ROLLBACK_IN_PROGRESS:-0}" = 1 ]; then
    if [ "${RESTORE_FINISHED:-0}" = 1 ]; then
      rollback_restored || true
      exit 1
    fi
    rollback_interrupted || true
    exit 1
  fi
  rollback_cleanup || true
  exit 1
}
RESTORE_FAILED_LINE="DATABASE RESTORE FAILED. CROK was restarted on the previous package. The database was not restored."
DISARM_FAILED_LINE="CROK RESTORE DISARM FAILED. crok_restore may still be able to log in. The lock was released. The next crok doctor or crok update clears a stale lock and disarms the role. A stale lock does not block the next update or restore."
ROLLBACK_INTERRUPTED_LINE="ROLLBACK INTERRUPTED. crok was left stopped. The restore lock stays so the next crok doctor exits 1. The database may still be the post-migration database. The deploy was marked failed."
ROLLBACK_RESTORED_LINE="ROLLBACK INTERRUPTED after pg_restore finished. crok was restarted on the previous package. The database is the restored pre-update copy. The deploy was marked failed."
ROLLBACK_RESTORED_DOWN_LINE="ROLLBACK INTERRUPTED after pg_restore finished. crok could not be restarted and was left stopped. The restore lock stays so the next crok doctor exits 1. The database is the restored pre-update copy. The deploy was marked failed."
ROLLBACK_HEALTH_LINE="ROLLBACK INTERRUPTED during the health check after pg_restore finished. crok was restarted on the previous package. The database is the restored pre-update copy. The deploy was marked failed."
DISARM_NOTE=""
ROLLBACK_IN_PROGRESS=0
ROLLBACK_SIGNAL=0
RESTORE_FINISHED=0
RESTORE_RUNNING=0
ROLLBACK_HEALTH=0
# The restore puts the pre-update deploys table back, so a step on the open
# row is deleted. The note is written after that restore and is what remains.
rollback_note_line() {
  if [ -n "${DISARM_NOTE:-}" ]; then
    printf '%s %s' "$1" "$DISARM_NOTE"
    return 0
  fi
  printf '%s' "$1"
}

# Reinstall PREV_DEB and restore PRE_BACKUP (migrations only go forward, so data goes back too).
# The service is restarted even when the database restore fails.
do_rollback() {
  trap rollback_cleanup EXIT
  ROLLBACK_IN_PROGRESS=1
  RESTORE_FINISHED=0
  RESTORE_RUNNING=0
  ROLLBACK_HEALTH=0
  [ -n "${PREV_DEB:-}" ] && [ -f "$PREV_DEB" ] || die "no previous package kept; cannot roll back automatically. Backup: ${PRE_BACKUP:-none}"
  say "Rolling back to $(deb_version "$PREV_DEB")"
  if [ "${CROK_UPDATE_LIB:-0}" != 1 ]; then
    dpkg --configure -a >/dev/null 2>&1 || true
  fi
  stop_crok
  if ! apt_install "$PREV_DEB"; then
    restart_crok || true
    ROLLBACK_IN_PROGRESS=0
    die "reinstalling $PREV_DEB failed. Fix apt, then: sudo crok update rollback --yes"
  fi
  restore_rc=0
  if [ -n "${PRE_BACKUP:-}" ] && [ -f "$PRE_BACKUP" ]; then
    # The previous package is what is installed now, so this is its backup.sh.
    # Hold the lock for every remote restore. crok is stopped above, and the
    # backup check treats a stopped service plus an unheld lock as an
    # interrupted rollback and refuses the restore. Arm only when that script
    # reads a crok_restore login. 39679b6 does. A script that restores as
    # crok does not, and an arm failure must not block it.
    if update_is_remote; then
      hold_restore_lock
    fi
    if update_is_remote && restore_script_needs_arm; then
      if ! arm_restore_for_rollback; then
        restore_rc=1
        say "Could not arm crok_restore. The database will not be restored."
      fi
    fi
    if [ "$restore_rc" = 0 ]; then
      say "Restoring database from $PRE_BACKUP"
      RESTORE_RUNNING=1
      if sh "$(backup_script)" restore "$PRE_BACKUP" --yes; then
        RESTORE_FINISHED=1
      else
        restore_rc=1
      fi
      RESTORE_RUNNING=0
    fi
  fi
  rollback_disarm || true
  restart_crok || true
  if [ "$restore_rc" != 0 ]; then
    printf 'crok update: %s\n' "$RESTORE_FAILED_LINE" >&2
    log "$RESTORE_FAILED_LINE"
    deploy_step rollback failed "$RESTORE_FAILED_LINE"
    if healthy; then
      say "CROK $(installed) was restarted on the previous package. The database was not restored."
    else
      log "rollback unhealthy -> $(installed)"
    fi
    ROLLBACK_IN_PROGRESS=0
    return 1
  fi
  ROLLBACK_HEALTH=1
  if healthy; then
    ROLLBACK_HEALTH=0
    ROLLBACK_IN_PROGRESS=0
    say "Rolled back; CROK $(installed) is healthy."
    log "rollback ok -> $(installed)"
    return 0
  fi
  ROLLBACK_HEALTH=0
  ROLLBACK_IN_PROGRESS=0
  log "rollback unhealthy -> $(installed)"
  die "rolled back but CROK is still unhealthy (journalctl -u crok)."
}
# Finish the open deploys row only after do_rollback has written its step.
# deploy_finish clears DEPLOY_ID, and a step after that never reaches Diagnostics.
rollback_or_exit() {
  if ! do_rollback; then
    deploy_finish failed
    deploy_note failed "$new" "$(rollback_note_line "$RESTORE_FAILED_LINE")"
    exit 1
  fi
  deploy_finish rolled_back
  deploy_note rolled_back "$new" "$(rollback_note_line "$1")"
  exit 1
}

# A test sources this file and stops here. Executing it continues.
if [ "${CROK_UPDATE_LIB:-0}" = 1 ]; then
  return 0 2>/dev/null || true
fi

cd /tmp
[ "$(id -u)" = 0 ] || die "run as root (sudo)."
. /opt/crok/lib/load-env.sh
crok_load_env
RELEASE_BASE=${CROK_RELEASE_BASE:-https://get.crok.us.com/releases/latest}
CROK_PUBKEY=${CROK_PUBKEY:-}
TIMEOUT=${CROK_UPDATE_HEALTH_TIMEOUT:-90}
arch=$(dpkg --print-architecture)
work=""
trap rollback_cleanup EXIT
trap 'rollback_on_signal' INT TERM
sweep_stale_secret_files || true

mode=update deb="" url="" check=0 yes=0 rollback=1 force=0
case "${1:-}" in rollback|history) mode=$1; shift ;; esac
while [ $# -gt 0 ]; do
  case "$1" in
    --deb) deb=$2; shift ;;
    --url) url=$2; shift ;;
    --check) check=1 ;;
    --yes|-y) yes=1 ;;
    --no-rollback) rollback=0 ;;
    --timeout) TIMEOUT=$2; shift ;;
    *) die "unknown option $1 (see: crok help)" ;;
  esac; shift
done

if [ "$mode" = history ]; then cat "$REL/history" 2>/dev/null || echo "no updates yet"; exit 0; fi

exec 9>"$LOCK"
flock -n 9 || die "another crok update is running."

if [ "$mode" = rollback ]; then
  [ -r "$REL/last" ] || die "no previous update recorded in $REL/last."
  . "$REL/last"
  [ "$yes" = 1 ] || die "this reinstalls $(basename "${PREV_DEB:-?}") and restores ${PRE_BACKUP:-no backup}, dropping data written since. Re-run with --yes."
  if ! do_rollback; then
    deploy_note failed "${new:-}" "$(rollback_note_line "$RESTORE_FAILED_LINE")"
    exit 1
  fi
  # The restored package is what is running. Its build-info is not the deploy
  # that failed, so a clean rollback does not write a rolled-back row for it.
  exit 0
fi

# 1. Get and verify the package.
work=$(mktemp -d)
if [ -n "$deb" ]; then
  [ -f "$deb" ] || die "no such file: $deb"
  cp "$deb" "$work/crok.deb"; want=${CROK_DEB_SHA256:-}
elif [ -z "$url" ] && [ -f /etc/apt/sources.list.d/crok.sources ]; then
  say "Checking the CROK apt repo"
  apt-get update -q >/dev/null || die "apt update failed (signature or network)."
  cand=$(apt-cache policy crok | awk '/Candidate:/{print $2}')
  [ -n "$cand" ] && [ "$cand" != "(none)" ] || die "the apt repo has no crok package for $arch."
  (cd "$work" && apt-get download -q "crok=$cand" >/dev/null) || die "download from the apt repo failed."
  mv "$work"/crok_*.deb "$work/crok.deb"; want="" apt_verified=1
else
  url=${url:-$RELEASE_BASE/crok_latest_$arch.deb}
  command -v curl >/dev/null || die "curl is needed to download updates."
  say "Downloading $url"
  curl -fsSL "$url" -o "$work/crok.deb" || die "download failed."
  curl -fsSL "$url.sha256" -o "$work/sha" || die "missing $url.sha256."
  want=$(cut -d' ' -f1 "$work/sha")
  if [ -n "$CROK_PUBKEY" ]; then
    command -v minisign >/dev/null || die "minisign is needed to verify the signature (apt install minisign)."
    curl -fsSL "$url.minisig" -o "$work/crok.deb.minisig" || die "missing signature."
    minisign -Vm "$work/crok.deb" -P "$CROK_PUBKEY" -x "$work/crok.deb.minisig" >/dev/null || die "BAD SIGNATURE, not installing."
    say "Signature verified."
  fi
fi
if [ -n "$want" ]; then
  echo "$want  $work/crok.deb" | sha256sum -c --quiet - || die "SHA-256 mismatch, not installing."
  say "Checksum verified."
elif [ "${apt_verified:-0}" = 1 ]; then say "Verified by apt (signed repo)."
elif [ -z "$deb" ]; then die "no checksum to verify against."
fi
[ "$(dpkg-deb -f "$work/crok.deb" Package)" = crok ] || die "that is not a crok package."
[ "$(dpkg-deb -f "$work/crok.deb" Architecture)" = "$arch" ] || die "package is not for $arch."
new=$(deb_version "$work/crok.deb"); cur=$(installed)
printf 'Installed: %s\nAvailable: %s\n' "${cur:-none}" "$new"
if [ -n "$cur" ] && ! dpkg --compare-versions "$new" gt "$cur"; then
  # A named file plus --yes is the deploy gate: install that package even when
  # the version is the same or older. --check still only reports.
  if [ -n "$deb" ] && [ "$yes" = 1 ] && [ "$check" != 1 ]; then
    force=1
    echo "Version $new is not newer than $cur; installing this file because --deb and --yes were given."
  else
    echo "Already up to date."; exit 0
  fi
fi
FORCE_REINSTALL=0
[ "$force" = 1 ] && FORCE_REINSTALL=1
[ "$check" = 1 ] && { echo "Update available (sudo crok update)."; exit 0; }
[ -n "$cur" ] || die "crok is not installed; use bootstrap.sh."
deploy_approval_gate "$work/crok.deb"

# 2. Keep the current package and back up the database.
install -d -m 750 "$REL"
PREV_DEB=$(keep_current) || { [ "$rollback" = 1 ] && [ "$yes" != 1 ] && die "cannot keep a copy of $cur for rollback (install dpkg-repack, or re-run with --yes to update without package rollback)."; PREV_DEB=""; }
PRE_BACKUP=""
# Same files systemd loads. A URL that exists only under env.d must not be skipped.
if [ -z "${DATABASE_URL:-}" ]; then
  die "DATABASE_URL isn't set in /etc/crok/env.d/*.env or $ENV. Refusing to update without a backup and migrations."
fi
say "Checking backups can read forced row-security tables"
sh /opt/crok/lib/backup.sh check || die "backup check failed; nothing was changed. Nightly backups and this update would fail or omit ai_* rows."
say "Backing up the database"
DUMP_FROM=$(deploy_now)
# backup.sh prints "<path> (<size>)". The size can contain a space ("3.1 MiB").
out=$(sh /opt/crok/lib/backup.sh backup --label "pre-update-$(printf '%s' "$cur" | tr -c 'A-Za-z0-9.' '_')") || die "backup failed; nothing was changed."
echo "$out"; PRE_BACKUP=${out%% (*}
DUMP_TO=$(deploy_now)
printf 'PREV_DEB=%s\nPRE_BACKUP=%s\nFROM=%s\nTO=%s\n' "$PREV_DEB" "$PRE_BACKUP" "$cur" "$new" > "$REL/last"

# 3. Migrate from the new package while the current version keeps running.
# 4. Install (postinst migrates again; already applied files are a no-op) and health check.
say "Applying migrations from $new before switching versions"
deploy_capture_info "$work/crok.deb"
MIGRATE_FROM=$(deploy_now)
if ! migrate_from_deb "$work/crok.deb"; then
  MIGRATE_TO=$(deploy_now)
  log "update FAILED migrate $cur -> $new (old version still running)"
  deploy_start
  DEPLOY_STEP_FROM=$DUMP_FROM; DEPLOY_STEP_TO=$DUMP_TO
  deploy_step backup ok "backup ${PRE_BACKUP:-none}"
  DEPLOY_STEP_FROM=$MIGRATE_FROM; DEPLOY_STEP_TO=$MIGRATE_TO
  deploy_step migrate failed "migration failed; previous version still running"
  DEPLOY_STEP_FROM=""; DEPLOY_STEP_TO=""
  deploy_finish failed
  die "migration failed. CROK ${cur} is still installed and was not restarted."
fi
MIGRATE_TO=$(deploy_now)
deploy_start
DEPLOY_STEP_FROM=$DUMP_FROM; DEPLOY_STEP_TO=$DUMP_TO
deploy_step backup ok "backup ${PRE_BACKUP:-none}; from ${cur:-none}"
DEPLOY_STEP_FROM=$MIGRATE_FROM; DEPLOY_STEP_TO=$MIGRATE_TO
deploy_step migrate ok
DEPLOY_STEP_FROM=""; DEPLOY_STEP_TO=""
say "Installing $new"
deploy_step install start
if ! apt_install "$work/crok.deb"; then
  deploy_step install failed "apt install failed"
  echo "crok update: $new failed to install." >&2
  log "update FAILED $cur -> $new"
  if [ "$rollback" != 1 ]; then
    deploy_finish failed
    die "--no-rollback given; left as is. Roll back with: sudo crok update rollback --yes"
  fi
  rollback_or_exit "install failed; previous package restored"
fi
deploy_step install ok
deploy_step restart start
if [ -d /run/systemd/system ] && ! systemctl restart crok; then
  deploy_step restart failed "systemctl restart crok failed"
  echo "crok update: $new did not restart." >&2
  log "update FAILED $cur -> $new"
  if [ "$rollback" != 1 ]; then
    deploy_finish failed
    die "--no-rollback given; left as is. Roll back with: sudo crok update rollback --yes"
  fi
  rollback_or_exit "restart failed; previous package restored"
fi
deploy_step restart ok
say "Health check (up to ${TIMEOUT}s)"
deploy_step health start
if healthy; then
  deploy_step health ok
  warn_office_signer || true
  warn_windows_signin || true
  deploy_finish ok
  cp "$work/crok.deb" "$REL/crok_${new}_$arch.deb"; chmod 640 "$REL/crok_${new}_$arch.deb"
  # Keep only the current and previous packages.
  ls -1t "$REL"/crok_*.deb 2>/dev/null | tail -n +3 | while read -r f; do rm -f "$f"; done
  log "update ok $cur -> $new"
  say "CROK $new is running and healthy. (Undo: sudo crok update rollback --yes)"
  say "File volumes"
  (cd /opt/crok/app && /opt/crok/bin/crok-node scripts/volume-coverage.mjs) || say "WARN  file volume check did not finish"
  exit 0
fi
deploy_step health failed "health check did not pass"
log "update FAILED $cur -> $new"
echo "crok update: $new failed to install or did not become healthy." >&2
if [ "$rollback" != 1 ]; then
  deploy_finish failed
  die "--no-rollback given; left as is. Roll back with: sudo crok update rollback --yes"
fi
rollback_or_exit "health check failed; previous package restored"
