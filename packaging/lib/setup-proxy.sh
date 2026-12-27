#!/bin/sh
# crok setup proxy: HTTPS on 443 (Caddy) -> 127.0.0.1:3000. The app itself stays on
# 127.0.0.1; every page still requires sign-in. Without --lan, sets BETTER_AUTH_URL to https://NAME.
#
#   crok setup proxy [--hostname NAME] [--tls internal|acme|file]
#                    [--email ADDR] [--cert PATH --key PATH] [--lan]
#                    [--rotate-secret]
#
# TLS modes:
#   internal  Caddy's local CA (browsers warn). Default when NAME is an IP.
#             If the existing Caddyfile has auto_https off or disable_certs,
#             the site uses a certificate file instead: Caddy does not present
#             a tls internal leaf for an IP while automatic HTTPS is disabled.
#   acme      Let's Encrypt (HTTP-01). Default when NAME is a DNS hostname.
#             Needs --email and ports 80+443 reachable; DNS must point here.
#             Refused when the existing Caddyfile disables automatic certificates.
#   file      Bring-your-own certificate (--cert and --key, PEM).
#
# --lan binds Caddy to this machine's LAN IPv4 on port 443, answers any Host
# (an overlay serve in front forwards the overlay network name as Host), and sends
# X-CROK-Ingress from /etc/crok/env.d/ingress.env (mode 0600). It does not
# change the public URL and it does not change the firewall. Allow TCP 443
# from 192.0.2.0/24 on this container. A value already in that file is kept.
# --rotate-secret replaces it, restarts caddy, and asks for a crok restart.
# It does not edit other sites in the Caddyfile.
#
# The packaged caddy unit runs `caddy run --environ`, which copies the process
# environment into the journal. This command installs
# /etc/systemd/system/caddy.service.d/no-environ.conf: ExecStart is reset to
# the distro command without that flag (config path and other flags stay).
# Package removal and a downgrade delete that file.
#
# The site is /etc/caddy/crok.d/crok.caddy. An existing Caddyfile is kept;
# one import line is added when it is missing. Global options already in
# that file are not changed. A missing Caddyfile, or one that still starts
# with "# Managed by crok setup proxy", is written as a small file: the
# import, plus the globals this command used to set itself.
#
# Without --hostname the machine's primary IPv4 is used (internal CA).
# Config is saved in /etc/crok/proxy.conf (re-run to change).
set -eu

# CROK_PROXY_ROOT is an absolute scratch prefix for tests. It relocates every
# path under that directory and skips apt, systemd, and the root check.
prefix=${CROK_PROXY_ROOT:-}
prefix=${prefix%/}
case "$prefix" in
  "") ;;
  /*) ;;
  *) printf 'crok setup proxy: CROK_PROXY_ROOT must be an absolute path.\n' >&2; exit 1 ;;
esac
ENV=${prefix}/etc/crok/crok.env
CONF=${prefix}/etc/crok/proxy.conf
CADDY_DIR=${prefix}/etc/caddy
CADDYFILE=${prefix}/etc/caddy/Caddyfile
SITE_DIR=${prefix}/etc/caddy/crok.d
SITE=${prefix}/etc/caddy/crok.d/crok.caddy
INTERNAL_CRT=${prefix}/etc/caddy/crok.d/internal.crt
INTERNAL_KEY=${prefix}/etc/caddy/crok.d/internal.key
INGRESS_DIR=${prefix}/etc/crok/env.d
INGRESS_FILE=$INGRESS_DIR/ingress.env
CADDY_DROPIN_DIR=${prefix}/etc/systemd/system/caddy.service.d
CADDY_DROPIN=$CADDY_DROPIN_DIR/crok-ingress.conf
CADDY_NO_ENVIRON=$CADDY_DROPIN_DIR/no-environ.conf
# Debian's caddy package and the upstream unit both ship this ExecStart.
# Used only when no unit file is on disk yet.
CADDY_DEBIAN_EXECSTART="/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile"
IMPORT_LINE="import ${SITE}"
dropin_changed=0

die() { printf 'crok setup proxy: %s\n' "$*" >&2; exit 1; }
[ -n "$prefix" ] || [ "$(id -u)" = 0 ] || die "run as root."

ensure_dir() {
  # $1 path  $2 mode  $3 group (optional, production only)
  if [ -n "$prefix" ]; then
    mkdir -p "$1"
    chmod "$2" "$1"
    return 0
  fi
  if [ -n "${3:-}" ]; then
    install -d -m "$2" -o root -g "$3" "$1"
  else
    install -d -m "$2" "$1"
  fi
}

own_file() {
  # $1 path  $2 mode  $3 group (optional)
  if [ -n "$prefix" ]; then
    chmod "$2" "$1"
    return 0
  fi
  if [ -n "${3:-}" ]; then
    chown "root:$3" "$1"
  else
    chown root:root "$1"
  fi
  chmod "$2" "$1"
}

strip_environ_flag() {
  printf '%s\n' "$1" | awk '
    {
      out = ""
      for (i = 1; i <= NF; i++) {
        if ($i == "--environ" || $i == "--environ=true" || $i == "--environ=1") continue
        out = (out == "" ? $i : out " " $i)
      }
      print out
    }
  '
}

caddy_base_unit() {
  for f in \
    "${prefix}/etc/systemd/system/caddy.service" \
    "${prefix}/run/systemd/system/caddy.service" \
    "${prefix}/lib/systemd/system/caddy.service" \
    "${prefix}/usr/lib/systemd/system/caddy.service"
  do
    if [ -f "$f" ]; then
      printf '%s\n' "$f"
      return 0
    fi
  done
  return 1
}

# Effective ExecStart lines, ignoring no-environ.conf so a second run still
# sees the distro command. One command per line. Debian's unit is the fallback
# when nothing is installed (test prefix, or caddy not installed yet).
caddy_execstart_lines() {
  map=$(mktemp -d)
  files=$(mktemp)
  found=0
  had_unit=0
  base=""
  if base=$(caddy_base_unit); then
    printf '%s\n' "$base" >> "$files"
    found=1
    had_unit=1
  fi
  for dir in \
    "${prefix}/usr/lib/systemd/system/caddy.service.d" \
    "${prefix}/lib/systemd/system/caddy.service.d" \
    "${prefix}/run/systemd/system/caddy.service.d" \
    "${prefix}/etc/systemd/system/caddy.service.d"
  do
    if [ ! -d "$dir" ]; then
      continue
    fi
    for f in "$dir"/*.conf; do
      if [ ! -f "$f" ]; then
        continue
      fi
      bn=$(basename "$f")
      if [ "$bn" = "no-environ.conf" ]; then
        continue
      fi
      case "$bn" in
        .*) continue ;;
      esac
      printf '%s\n' "$f" > "$map/$bn"
      found=1
    done
  done
  for bn in "$map"/*; do
    if [ -f "$bn" ]; then
      cat "$bn" >> "$files"
    fi
  done
  if [ "$found" != 1 ]; then
    rm -rf "$map"
    rm -f "$files"
    printf '%s\n' "$CADDY_DEBIAN_EXECSTART"
    return 0
  fi
  rc=0
  awk '
    /^[[:space:]]*[#;]/ { next }
    {
      line = $0
      sub(/\r$/, "", line)
      sub(/^[[:space:]]+/, "", line)
      if (tolower(substr(line, 1, 10)) != "execstart=") next
      val = substr(line, 11)
      sub(/^[[:space:]]+/, "", val)
      if (val == "") { n = 0; next }
      n++
      cmd[n] = val
    }
    END {
      if (n == 0) exit 1
      for (i = 1; i <= n; i++) print cmd[i]
    }
  ' $(cat "$files") || rc=$?
  rm -rf "$map"
  rm -f "$files"
  if [ "$rc" != 0 ]; then
    if [ "$had_unit" != 1 ]; then
      printf '%s\n' "$CADDY_DEBIAN_EXECSTART"
      return 0
    fi
    return 1
  fi
  return 0
}

install_no_environ_dropin() {
  ensure_dir "$CADDY_DROPIN_DIR" 755
  lines=$(mktemp)
  if ! caddy_execstart_lines > "$lines"; then
    rm -f "$lines"
    return 1
  fi
  if [ ! -s "$lines" ]; then
    rm -f "$lines"
    return 1
  fi
  tmp=$(mktemp "$CADDY_DROPIN_DIR/.no-environ.XXXXXX")
  {
    printf '%s\n' '# Installed by crok setup proxy. Stops caddy from copying its process environment into the journal.'
    printf '%s\n' '[Service]'
    printf '%s\n' 'ExecStart='
    while IFS= read -r line || [ -n "$line" ]; do
      if [ -z "$line" ]; then
        continue
      fi
      stripped=$(strip_environ_flag "$line")
      case "$stripped" in
        *"--environ"*)
          rm -f "$tmp" "$lines"
          return 1
          ;;
      esac
      case "$stripped" in
        *caddy*) ;;
        *)
          rm -f "$tmp" "$lines"
          return 1
          ;;
      esac
      printf 'ExecStart=%s\n' "$stripped"
    done < "$lines"
  } > "$tmp"
  rm -f "$lines"
  if ! grep -q '^ExecStart=/' "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  chmod 644 "$tmp"
  if [ -f "$CADDY_NO_ENVIRON" ] && cmp -s "$tmp" "$CADDY_NO_ENVIRON"; then
    rm -f "$tmp"
    dropin_changed=0
    return 0
  fi
  mv "$tmp" "$CADDY_NO_ENVIRON"
  dropin_changed=1
  return 0
}

remove_no_environ_dropin() {
  if [ -f "$CADDY_NO_ENVIRON" ]; then
    rm -f "$CADDY_NO_ENVIRON"
  fi
  if [ -d "$CADDY_DROPIN_DIR" ]; then
    rmdir "$CADDY_DROPIN_DIR" 2>/dev/null || true
  fi
  dropin_changed=1
  return 0
}

reload_caddy_unit() {
  if [ -n "$prefix" ]; then
    return 0
  fi
  if [ ! -d /run/systemd/system ]; then
    return 0
  fi
  systemctl daemon-reload >/dev/null 2>&1 || true
  return 0
}

# crok.service loads env.d/*.env. caddy's drop-in points EnvironmentFile at
# the same file. One rename updates both sides. The value is never printed.
write_ingress_secret() {
  ensure_dir "$INGRESS_DIR" 750 crok
  tmp=$(mktemp "$INGRESS_DIR/.ingress.XXXXXX")
  if [ -f "$INGRESS_FILE" ]; then
    grep -v -E '^CROK_INGRESS_SECRET=' "$INGRESS_FILE" > "$tmp" || true
    if [ -s "$tmp" ] && ! file_ends_with_newline "$tmp"; then
      printf '\n' >> "$tmp"
    fi
  else
    printf '%s\n' '# LAN ingress secret. Caddy sends it as X-CROK-Ingress. Do not log this file.' > "$tmp"
  fi
  printf 'CROK_INGRESS_SECRET=%s\n' "$1" >> "$tmp"
  own_file "$tmp" 0600
  mv "$tmp" "$INGRESS_FILE"
  return 0
}

write_caddy_ingress_dropin() {
  ensure_dir "$CADDY_DROPIN_DIR" 755
  tmp=$(mktemp "$CADDY_DROPIN_DIR/.crok-ingress.XXXXXX")
  printf '%s\n' '[Service]' "EnvironmentFile=-${INGRESS_FILE}" > "$tmp"
  chmod 644 "$tmp"
  if [ -f "$CADDY_DROPIN" ] && cmp -s "$tmp" "$CADDY_DROPIN"; then
    rm -f "$tmp"
    return 0
  fi
  mv "$tmp" "$CADDY_DROPIN"
  return 0
}

copy_aside() {
  # $1 source. Prints a temp path with the same bytes, mode 0600.
  dest=$(mktemp "$(dirname "$1")/.aside.XXXXXX")
  cp "$1" "$dest"
  chmod 0600 "$dest"
  printf '%s\n' "$dest"
}

restore_aside() {
  # $1 existed (0/1)  $2 path  $3 aside copy  $4 mode
  mode=${4:-0600}
  if [ "$1" = 1 ] && [ -n "${3:-}" ] && [ -f "$3" ]; then
    cp "$3" "$2"
    chmod "$mode" "$2"
  else
    if [ "$1" != 1 ]; then
      rm -f "$2"
    fi
  fi
  if [ -n "${3:-}" ]; then
    rm -f "$3"
  fi
  return 0
}

rotate_ingress_secret() {
  command -v caddy >/dev/null 2>&1 || die "caddy is not on PATH."
  if [ ! -f "$CADDYFILE" ]; then
    die "no Caddyfile yet. Run crok setup proxy --lan first."
  fi
  caddy_before=$(mktemp)
  cp "$CADDYFILE" "$caddy_before"
  site_before=""
  if [ -f "$SITE" ]; then
    site_before=$(mktemp)
    cp "$SITE" "$site_before"
  fi
  had=0
  aside=""
  if [ -f "$INGRESS_FILE" ]; then
    had=1
    aside=$(copy_aside "$INGRESS_FILE")
  fi
  drop_had=0
  drop_aside=""
  if [ -f "$CADDY_DROPIN" ]; then
    drop_had=1
    drop_aside=$(copy_aside "$CADDY_DROPIN")
  fi
  environ_had=0
  if [ -f "$CADDY_NO_ENVIRON" ]; then
    environ_had=1
  fi
  new=$(od -An -N 32 -tx1 /dev/urandom | tr -d ' \n')
  case "$new" in
    ""|CHANGE_ME|change_me)
      rm -f "$caddy_before" "$site_before" "$aside" "$drop_aside"
      die "could not generate an ingress value."
      ;;
  esac
  if ! write_ingress_secret "$new"; then
    restore_aside "$had" "$INGRESS_FILE" "$aside" 0600
    restore_aside "$drop_had" "$CADDY_DROPIN" "$drop_aside" 644
    rm -f "$caddy_before" "$site_before"
    die "could not write the ingress file."
  fi
  if ! write_caddy_ingress_dropin; then
    restore_aside "$had" "$INGRESS_FILE" "$aside" 0600
    restore_aside "$drop_had" "$CADDY_DROPIN" "$drop_aside" 644
    rm -f "$caddy_before" "$site_before"
    die "could not write the caddy ingress drop-in."
  fi
  if ! install_no_environ_dropin; then
    restore_aside "$had" "$INGRESS_FILE" "$aside" 0600
    restore_aside "$drop_had" "$CADDY_DROPIN" "$drop_aside" 644
    if [ "$environ_had" != 1 ]; then
      remove_no_environ_dropin
    fi
    rm -f "$caddy_before" "$site_before"
    die "could not install the caddy drop-in."
  fi
  ingress_secret=$new
  lan=1
  if ! validate_caddy; then
    restore_aside "$had" "$INGRESS_FILE" "$aside" 0600
    restore_aside "$drop_had" "$CADDY_DROPIN" "$drop_aside" 644
    if [ "$environ_had" != 1 ]; then
      remove_no_environ_dropin
    fi
    rm -f "$caddy_before" "$site_before"
    die "Caddyfile failed validation. Restored the previous ingress file. No site file was changed."
  fi
  if ! cmp -s "$caddy_before" "$CADDYFILE"; then
    cp "$caddy_before" "$CADDYFILE"
    rm -f "$caddy_before" "$site_before" "$aside" "$drop_aside"
    die "rotation changed the Caddyfile. Restored it."
  fi
  rm -f "$caddy_before"
  if [ -n "$site_before" ]; then
    if ! cmp -s "$site_before" "$SITE"; then
      cp "$site_before" "$SITE"
      rm -f "$site_before" "$aside" "$drop_aside"
      die "rotation changed the crok site file. Restored it."
    fi
    rm -f "$site_before"
  fi
  rm -f "$aside" "$drop_aside"
  reload_caddy_unit
  if [ -z "$prefix" ] && [ -d /run/systemd/system ]; then
    if ! systemctl restart caddy; then
      die "caddy failed to start (journalctl -u caddy). Restart crok after caddy is up: sudo systemctl restart crok"
    fi
  fi
  echo "Rotated the ingress value in /etc/crok/env.d/ingress.env (mode 0600)."
  echo "Restart crok so the app reads it: sudo systemctl restart crok"
  return 0
}

# First token of the top-level auto_https directive, or "none".
# Comments and nested blocks are ignored. The file itself is not modified.
caddy_auto_https_mode() {
  [ -f "$1" ] || { printf 'none\n'; return 0; }
  awk '
    function strip(s,    i, c, q, out) {
      q = ""
      out = ""
      for (i = 1; i <= length(s); i++) {
        c = substr(s, i, 1)
        if (q == "" && c == "#") break
        if (q == "" && (c == "\"" || c == "\047")) { q = c; out = out c; continue }
        if (q != "" && c == q) { q = ""; out = out c; continue }
        out = out c
      }
      return out
    }
    function take(buf,    orig) {
      gsub(/^[ \t]+|[ \t]+$/, "", buf)
      if (buf == "") return
      orig = $0
      $0 = buf
      if ($1 == "auto_https" && NF >= 2 && found == "") found = $2
      $0 = orig
    }
    BEGIN { state = "seek"; depth = 0; found = ""; buf = "" }
    {
      line = strip($0)
      sub(/\r$/, "", line)
      if (state == "seek") {
        tmp = line
        gsub(/^[ \t]+|[ \t]+$/, "", tmp)
        if (tmp == "") next
        if (substr(tmp, 1, 1) != "{") exit
        state = "in"
      }
      if (state != "in") next
      n = length(line)
      i = 1
      while (i <= n) {
        c = substr(line, i, 1)
        if (c == "{") {
          if (depth == 1) buf = ""
          depth++
        } else if (c == "}") {
          if (depth == 1) take(buf)
          buf = ""
          depth--
          if (depth <= 0) { state = "done"; break }
        } else if (depth == 1) {
          buf = buf c
        }
        i++
      }
      if (state == "in" && depth == 1) take(buf)
      buf = ""
      if (state == "done") exit
    }
    END { if (found == "") print "none"; else print found }
  ' "$1"
}

caddy_is_managed() {
  [ -f "$CADDYFILE" ] || return 1
  head -n 1 "$CADDYFILE" | grep -q '^# Managed by crok setup proxy'
}

backup_file() {
  # $1 source. Prints the backup path. Copy is exact.
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  dest="$1.bak.${stamp}"
  n=0
  while [ -e "$dest" ]; do
    n=$((n + 1))
    dest="$1.bak.${stamp}.${n}"
  done
  cp -p "$1" "$dest" 2>/dev/null || cp "$1" "$dest"
  printf '%s\n' "$dest"
}

file_ends_with_newline() {
  [ -s "$1" ] || return 0
  last=$(tail -c 1 "$1" | od -An -tx1 | tr -d ' \n')
  [ "$last" = "0a" ]
}

append_import() {
  if [ -s "$CADDYFILE" ] && ! file_ends_with_newline "$CADDYFILE"; then
    printf '\n' >> "$CADDYFILE"
  fi
  printf '%s\n' "$IMPORT_LINE" >> "$CADDYFILE"
}

has_import() {
  if [ -f "$CADDYFILE" ] && grep -F -x -q "$IMPORT_LINE" "$CADDYFILE"; then
    return 0
  fi
  return 1
}

write_fresh_caddyfile() {
  tmp=$(mktemp "$CADDY_DIR/.Caddyfile.XXXXXX")
  {
    printf '{\n'
    printf '\tadmin localhost:2019\n'
    if [ "$tls" = internal ]; then
      printf '\tskip_install_trust\n'
    fi
    if [ "$tls" = acme ]; then
      printf '\temail %s\n' "$email"
    fi
    printf '}\n'
    printf '%s\n' "$IMPORT_LINE"
  } > "$tmp"
  chmod 644 "$tmp"
  mv "$tmp" "$CADDYFILE"
}

internal_cert_matches() {
  [ -f "$INTERNAL_CRT" ] && [ -f "$INTERNAL_KEY" ] || return 1
  openssl x509 -in "$INTERNAL_CRT" -noout -checkend 2592000 >/dev/null 2>&1 || return 1
  san=$(openssl x509 -in "$INTERNAL_CRT" -noout -ext subjectAltName 2>/dev/null || true)
  if [ "$is_ip" = 1 ]; then
    printf '%s\n' "$san" | grep -F -q "IP Address:${name}" || return 1
  else
    printf '%s\n' "$san" | grep -F -q "DNS:${name}" || return 1
  fi
  cpub=$(openssl x509 -in "$INTERNAL_CRT" -noout -pubkey 2>/dev/null || true)
  kpub=$(openssl pkey -in "$INTERNAL_KEY" -pubout 2>/dev/null || true)
  if [ -n "$cpub" ] && [ "$cpub" = "$kpub" ]; then
    return 0
  fi
  return 1
}

lock_internal_key() {
  if [ -n "$prefix" ]; then
    chmod 600 "$INTERNAL_KEY"
    chmod 644 "$INTERNAL_CRT"
    return 0
  fi
  if getent group caddy >/dev/null 2>&1; then
    chown root:caddy "$INTERNAL_KEY" "$INTERNAL_CRT"
    chmod 640 "$INTERNAL_KEY"
    chmod 644 "$INTERNAL_CRT"
  else
    chown root:root "$INTERNAL_KEY" "$INTERNAL_CRT"
    chmod 600 "$INTERNAL_KEY"
    chmod 644 "$INTERNAL_CRT"
  fi
}

mint_internal_cert() {
  command -v openssl >/dev/null 2>&1 || die "openssl is required to create a certificate while automatic HTTPS is off."
  tmpk=$(mktemp "$SITE_DIR/.internal.key.XXXXXX")
  tmpc=$(mktemp "$SITE_DIR/.internal.crt.XXXXXX")
  if [ "$is_ip" = 1 ]; then san="IP:${name}"; else san="DNS:${name}"; fi
  err=$(mktemp)
  if ! openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes \
      -keyout "$tmpk" -out "$tmpc" \
      -subj "/CN=${name}" \
      -addext "subjectAltName=${san}" >/dev/null 2>"$err"; then
    cat "$err" >&2
    rm -f "$err" "$tmpk" "$tmpc"
    die "could not create a certificate for ${name}."
  fi
  rm -f "$err"
  mv "$tmpk" "$INTERNAL_KEY"
  mv "$tmpc" "$INTERNAL_CRT"
  lock_internal_key
}

render_site() {
  # $1 destination
  {
    printf '%s\n' '# Managed by crok setup proxy. Re-run it to change the name or TLS mode.'
    if [ "$static_internal" = 1 ]; then
      printf '%s\n' '# Automatic HTTPS is off in the Caddyfile, so this host uses a certificate file.'
    fi
    if [ "$lan" = 1 ]; then
      # Any Host: node1's overlay serve forwards the overlay network name as Host, not this IP.
      # Bound to this container's LAN address so it is not on other interfaces.
      printf 'https://:443 {\n'
      printf '\tbind %s\n' "$name"
    else
      printf 'https://%s {\n' "$name"
    fi
    case "$tls" in
      internal)
        if [ "$static_internal" = 1 ]; then
          printf '\ttls %s %s\n' "$INTERNAL_CRT" "$INTERNAL_KEY"
        else
          printf '\ttls internal\n'
        fi
        ;;
      file) printf '\ttls %s %s\n' "$cert" "$key" ;;
      acme) printf '\ttls %s\n' "$email" ;;
    esac
    printf '\tencode gzip\n'
    if [ "$lan" = 1 ]; then
      printf '\trequest_header -X-CROK-Ingress\n'
      printf '\treverse_proxy 127.0.0.1:3000 {\n'
      printf '\t\theader_up X-CROK-Ingress {env.CROK_INGRESS_SECRET}\n'
      printf '\t}\n'
    else
      printf '\treverse_proxy 127.0.0.1:3000\n'
    fi
    printf '}\n'
    # For ACME, do not add an http:// site: Caddy's automatic HTTPS owns :80 for the
    # HTTP-01 challenge and the redirect. For internal/file on a DNS name, redirect http.
    if [ "$tls" != acme ] && [ "$is_ip" = 0 ]; then
      printf 'http://%s {\n' "$name"
      printf '\tredir https://%s{uri}\n' "$name"
      printf '}\n'
    fi
  } > "$1"
}

redact_log() {
  if [ -n "${ingress_secret:-}" ]; then
    grep -v -F -e "$ingress_secret" "$1" >&2 || true
  else
    cat "$1" >&2
  fi
}

validate_caddy() {
  log=$(mktemp)
  rc=0
  if [ "$lan" = 1 ]; then
    CROK_INGRESS_SECRET="$ingress_secret" caddy validate --config "$CADDYFILE" --adapter caddyfile >"$log" 2>&1 || rc=$?
  else
    caddy validate --config "$CADDYFILE" --adapter caddyfile >"$log" 2>&1 || rc=$?
  fi
  if [ "$rc" != 0 ]; then
    redact_log "$log"
    rm -f "$log"
    return 1
  fi
  rm -f "$log"
  return 0
}

restore_copy() {
  # $1 existed (0/1)  $2 path  $3 backup
  if [ "$1" = 1 ]; then
    cp -p "$3" "$2" 2>/dev/null || cp "$3" "$2"
  else
    rm -f "$2"
  fi
}

name="" tls="" email="" cert="" key="" lan=0 rotate=0 install_dropin=0 remove_dropin=0
while [ $# -gt 0 ]; do
  case "$1" in
    --hostname) [ $# -ge 2 ] || die "--hostname needs a value"; name=$2; shift ;;
    --tls) [ $# -ge 2 ] || die "--tls needs internal, acme, or file"; tls=$2; shift ;;
    --email) [ $# -ge 2 ] || die "--email needs a value"; email=$2; shift ;;
    --cert) [ $# -ge 2 ] || die "--cert needs a path"; cert=$2; shift ;;
    --key) [ $# -ge 2 ] || die "--key needs a path"; key=$2; shift ;;
    --lan) lan=1 ;;
    --rotate-secret) rotate=1 ;;
    --install-caddy-dropin) install_dropin=1 ;;
    --remove-dropin) remove_dropin=1 ;;
    -h|--help)
      awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
      exit 0 ;;
    *) die "unknown option $1 (try: crok setup proxy --help)" ;;
  esac
  shift
done

if [ "$remove_dropin" = 1 ] || [ "$install_dropin" = 1 ]; then
  if [ "$rotate" = 1 ] || [ "$lan" = 1 ] || [ -n "$name" ] || [ -n "$tls" ] || [ -n "$email" ] || [ -n "$cert" ] || [ -n "$key" ]; then
    die "--install-caddy-dropin and --remove-dropin do not take other options."
  fi
  if [ "$remove_dropin" = 1 ] && [ "$install_dropin" = 1 ]; then
    die "pass only one of --install-caddy-dropin or --remove-dropin."
  fi
  if [ "$remove_dropin" = 1 ]; then
    remove_no_environ_dropin
    reload_caddy_unit
    exit 0
  fi
  if ! install_no_environ_dropin; then
    die "could not install the caddy drop-in."
  fi
  reload_caddy_unit
  if [ "$dropin_changed" = 1 ]; then
    printf '%s\n' updated
  else
    printf '%s\n' unchanged
  fi
  exit 0
fi

if [ "$rotate" = 1 ] && [ "$lan" = 0 ]; then
  if [ -n "$name" ] || [ -n "$tls" ] || [ -n "$email" ] || [ -n "$cert" ] || [ -n "$key" ]; then
    die "--rotate-secret does not take --hostname, --tls, --email, --cert, or --key. Run it alone, or with --lan."
  fi
  rotate_ingress_secret
  exit 0
fi

if [ -z "$name" ]; then
  name=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1)
  [ -n "$name" ] || name=$(hostname -I 2>/dev/null | awk '{print $1}')
  [ -n "$name" ] || die "could not find this machine's IP; pass --hostname."
fi
echo "$name" | grep -Eq '^[A-Za-z0-9.-]+$' || die "bad hostname: $name"

is_ip=0
echo "$name" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' && is_ip=1
if [ "$lan" = 1 ] && [ "$is_ip" != 1 ]; then
  die "--lan needs this machine's LAN IPv4 address (pass --hostname with an IP)."
fi

# Pick a TLS mode when the caller did not.
tls_explicit=0
[ -n "$tls" ] && tls_explicit=1
if [ -z "$tls" ]; then
  if [ "$is_ip" = 1 ] || [ "$lan" = 1 ]; then tls=internal
  else tls=acme
  fi
fi
if [ "$lan" = 1 ] && [ "$tls" = acme ]; then
  die "--lan cannot use Let's Encrypt on a private IP. Use --tls internal or --tls file."
fi
case "$tls" in
  internal|acme|file) ;;
  *) die "--tls must be internal, acme, or file (got: $tls)" ;;
esac

if [ "$tls" = acme ]; then
  [ "$is_ip" = 1 ] && die "Let's Encrypt needs a DNS name, not an IP. Use --tls internal or pass --hostname example.com."
  echo "$name" | grep -Eq '\.' || die "Let's Encrypt needs a fully-qualified name (got: $name)."
  [ -n "$email" ] || email=${CROK_ACME_EMAIL:-}
  if [ -z "$email" ]; then
    if [ "$tls_explicit" = 1 ]; then
      die "ACME needs --email (or CROK_ACME_EMAIL) so Let's Encrypt can reach you about the certificate."
    fi
    # Auto mode without an email: stay on the internal CA so bootstrap still works offline.
    echo "crok setup proxy: no --email; using --tls internal (pass --tls acme --email … for Let's Encrypt)." >&2
    tls=internal
  else
    echo "$email" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' || die "bad --email: $email"
  fi
fi

if [ "$tls" = file ]; then
  [ -n "$cert" ] || die "--tls file needs --cert PATH"
  [ -n "$key" ] || die "--tls file needs --key PATH"
  [ -f "$cert" ] || die "certificate not found: $cert"
  [ -f "$key" ] || die "private key not found: $key"
  cert=$(readlink -f "$cert")
  key=$(readlink -f "$key")
  # Refuse world-readable private keys (other-read bit).
  mode=$(stat -c '%a' "$key" 2>/dev/null || stat -f '%OLp' "$key")
  other=$(printf '%s' "$mode" | sed 's/.*\(.\)/\1/')
  case "$other" in
    0|1|2|3) ;; # no world-read
    *) die "private key $key is world-readable (mode $mode); chmod go-rwx it first." ;;
  esac
fi

# Decide how this run may touch an existing Caddyfile before installing or writing.
managed=0
auto_mode=none
if [ -f "$CADDYFILE" ] && caddy_is_managed; then
  managed=1
elif [ -f "$CADDYFILE" ]; then
  auto_mode=$(caddy_auto_https_mode "$CADDYFILE")
fi
if [ "$tls" = acme ] && { [ "$auto_mode" = off ] || [ "$auto_mode" = disable_certs ]; }; then
  die "this Caddyfile sets \"auto_https ${auto_mode}\", which blocks Let's Encrypt (--tls acme). crok will not change that global option. Use --tls internal or --tls file, or change the global option yourself."
fi
# auto_https off skips certificate management. A site-level "tls internal" still
# validates, but Caddy 2.10 and 2.11 do not present a leaf for an IP (no SNI, and
# the internal issuer is not filled at startup). A certificate file is the site
# block that completes the handshake. disable_certs is the same for issuance.
static_internal=0
if [ "$tls" = internal ] && { [ "$auto_mode" = off ] || [ "$auto_mode" = disable_certs ]; }; then
  static_internal=1
fi

if [ -z "$prefix" ]; then
  command -v caddy >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -q caddy >/dev/null || die "could not install caddy."
else
  command -v caddy >/dev/null 2>&1 || die "caddy is not on PATH."
fi
ensure_dir "$CADDY_DIR" 755
ensure_dir "${prefix}/etc/crok" 750 crok
ensure_dir "$INGRESS_DIR" 750 crok
ensure_dir "$SITE_DIR" 755

ingress_secret=""
if [ "$lan" = 1 ]; then
  if [ -f "$INGRESS_FILE" ]; then
    ingress_secret=$(grep -E '^CROK_INGRESS_SECRET=' "$INGRESS_FILE" | tail -n 1 | sed 's/^CROK_INGRESS_SECRET=//' | tr -d '"' | tr -d "'")
  fi
  need_new=0
  case "$ingress_secret" in
    ""|CHANGE_ME|change_me) need_new=1 ;;
  esac
  if [ "$rotate" = 1 ]; then
    need_new=1
  fi
  if [ "$need_new" = 1 ]; then
    ingress_secret=$(od -An -N 32 -tx1 /dev/urandom | tr -d ' \n')
    case "$ingress_secret" in
      ""|CHANGE_ME|change_me) die "could not generate an ingress value." ;;
    esac
    write_ingress_secret "$ingress_secret"
  fi
  own_file "$INGRESS_FILE" 0600
  write_caddy_ingress_dropin
fi

caddy_existed=0
site_existed=0
crt_existed=0
key_existed=0
caddy_backup=""
site_backup=""
crt_backup=""
key_backup=""
caddy_changed=0
site_changed=0
cert_changed=0
[ -f "$CADDYFILE" ] && caddy_existed=1
[ -f "$SITE" ] && site_existed=1
[ -f "$INTERNAL_CRT" ] && crt_existed=1
[ -f "$INTERNAL_KEY" ] && key_existed=1

if [ "$static_internal" = 1 ] && ! internal_cert_matches; then
  cert_changed=1
fi

site_tmp=$(mktemp)
render_site "$site_tmp"
if [ "$site_existed" = 1 ] && cmp -s "$site_tmp" "$SITE"; then
  site_changed=0
else
  site_changed=1
fi

if [ "$caddy_existed" = 0 ] || [ "$managed" = 1 ]; then
  caddy_changed=1
elif has_import; then
  caddy_changed=0
else
  caddy_changed=1
fi

if [ "$caddy_changed" = 1 ] || [ "$site_changed" = 1 ] || [ "$cert_changed" = 1 ]; then
  if [ "$caddy_changed" = 1 ] && [ "$caddy_existed" = 1 ]; then caddy_backup=$(backup_file "$CADDYFILE"); fi
  if [ "$site_existed" = 1 ] && [ "$site_changed" = 1 ]; then site_backup=$(backup_file "$SITE"); fi
  if [ "$cert_changed" = 1 ] && [ "$crt_existed" = 1 ]; then crt_backup=$(backup_file "$INTERNAL_CRT"); fi
  if [ "$cert_changed" = 1 ] && [ "$key_existed" = 1 ]; then key_backup=$(backup_file "$INTERNAL_KEY"); fi
  if [ "$cert_changed" = 1 ]; then mint_internal_cert; fi
  if [ "$site_changed" = 1 ]; then
    mv "$site_tmp" "$SITE"
    chmod 644 "$SITE"
  else
    rm -f "$site_tmp"
  fi
  if [ "$caddy_changed" = 1 ]; then
    if [ "$caddy_existed" = 0 ] || [ "$managed" = 1 ]; then
      write_fresh_caddyfile
    else
      append_import
    fi
  fi
  if ! validate_caddy; then
    if [ "$caddy_changed" = 1 ]; then restore_copy "$caddy_existed" "$CADDYFILE" "$caddy_backup"; fi
    if [ "$site_changed" = 1 ]; then restore_copy "$site_existed" "$SITE" "$site_backup"; fi
    if [ "$cert_changed" = 1 ]; then
      restore_copy "$crt_existed" "$INTERNAL_CRT" "$crt_backup"
      restore_copy "$key_existed" "$INTERNAL_KEY" "$key_backup"
    fi
    if [ "$caddy_changed" = 1 ] && [ "$caddy_existed" = 1 ]; then
      die "Caddyfile failed validation (caddy validate --config ${CADDYFILE} --adapter caddyfile). Restored the previous Caddyfile from ${caddy_backup}."
    fi
    if [ "$caddy_changed" = 1 ]; then
      die "Caddyfile failed validation (caddy validate --config ${CADDYFILE} --adapter caddyfile). Removed the new Caddyfile."
    fi
    die "Caddyfile failed validation (caddy validate --config ${CADDYFILE} --adapter caddyfile). Restored the previous crok site file."
  fi
else
  rm -f "$site_tmp"
  validate_caddy || die "Caddyfile failed validation (caddy validate --config ${CADDYFILE} --adapter caddyfile). No files were changed."
fi

url="https://$name"
if [ "$lan" != 1 ]; then
  tmp=$(mktemp "${prefix}/etc/crok/.crok.env.XXXXXX")
  grep -v -E '^(BETTER_AUTH_URL|CROK_PUBLIC_URL)=' "$ENV" > "$tmp" || true
  printf 'BETTER_AUTH_URL=%s\nCROK_PUBLIC_URL=%s\n' "$url" "$url" >> "$tmp"
  own_file "$tmp" 640 crok
  mv "$tmp" "$ENV"
fi

# Remember the chosen mode (no secrets; cert paths only).
umask 027
{
  printf '# Written by crok setup proxy. Re-run that command to change it.\n'
  printf 'HOSTNAME=%s\n' "$name"
  printf 'TLS_MODE=%s\n' "$tls"
  printf 'URL=%s\n' "$url"
  [ "$lan" = 1 ] && printf 'BIND=lan\n'
  [ -n "$email" ] && [ "$tls" = acme ] && printf 'ACME_EMAIL=%s\n' "$email"
  if [ "$tls" = file ]; then
    [ -n "$cert" ] && printf 'CERT_FILE=%s\n' "$cert"
    [ -n "$key" ] && printf 'KEY_FILE=%s\n' "$key"
  elif [ "$static_internal" = 1 ]; then
    printf 'CERT_FILE=%s\n' "$INTERNAL_CRT"
    printf 'KEY_FILE=%s\n' "$INTERNAL_KEY"
  fi
} > "$CONF"
own_file "$CONF" 640 crok

if ! install_no_environ_dropin; then
  die "could not install the caddy drop-in."
fi
reload_caddy_unit
if [ -z "$prefix" ] && [ -d /run/systemd/system ]; then
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl restart caddy || {
    if [ "$tls" = acme ]; then
      die "caddy failed to start. For Let's Encrypt, DNS for $name must point here and ports 80 and 443 must be open (journalctl -u caddy)."
    fi
    die "caddy failed to start (journalctl -u caddy)."
  }
fi

if [ -n "$caddy_backup" ]; then
  echo "Backed up the Caddyfile to $caddy_backup"
fi
if [ "$lan" = 1 ]; then
  echo "LAN: $url (Caddy on this container's LAN address, port 443, proxying to 127.0.0.1:3000)."
  echo "Allow TCP 443 from 192.0.2.0/24 to this container. This command does not change the firewall."
  echo "The ingress secret is in /etc/crok/env.d/ingress.env (mode 0600). Restart crok so the app reads it: sudo systemctl restart crok"
fi
case "$tls" in
  internal)
    if [ "$static_internal" = 1 ]; then
      echo "HTTPS: $url (certificate file ${INTERNAL_CRT}; automatic HTTPS is off in the existing Caddyfile, so tls internal would not present a leaf. Browsers will warn until this certificate is trusted)."
    else
      echo "HTTPS: $url (Caddy internal CA; browsers will warn until you trust it or switch to --tls acme / --tls file)."
    fi
    ;;
  acme)
    echo "HTTPS: $url (Let's Encrypt; DNS for $name must point here; ports 80 and 443 open)." ;;
  file)
    echo "HTTPS: $url (your certificate at $cert)." ;;
esac
