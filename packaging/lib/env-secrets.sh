#!/bin/sh
# Which secrets the package installer may write into /etc/crok/crok.env.
# A usable value already in env.d, or already in crok.env, is left alone.
# Empty and CHANGE_ME count as unset. Nothing here prints a secret.

secret_value() {
  file=$1
  key=$2
  [ -f "$file" ] || return 0
  grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 | sed "s/^${key}=//" | tr -d '"' | tr -d "'"
}

# 0 when the value is a real secret. A false check must not be a bare "&&"
# (dash set -e treats that as failure when it is the last command of a function).
secret_usable() {
  v=$(printf '%s' "$1" | tr -d '[:space:]')
  if [ -n "$v" ] && [ "$v" != "CHANGE_ME" ]; then
    return 0
  fi
  return 1
}

# 0 when any *.env in the directory has a usable value for the key.
secret_in_dir() {
  key=$1
  dir=$2
  [ -d "$dir" ] || return 1
  for f in "$dir"/*.env; do
    [ -f "$f" ] || continue
    v=$(secret_value "$f" "$key")
    if secret_usable "$v"; then return 0; fi
  done
  return 1
}

# 0 when postinst should generate the key. 1 when it must leave the files alone.
should_generate_secret() {
  key=$1
  crok_env=$2
  env_dir=$3
  if secret_in_dir "$key" "$env_dir"; then return 1; fi
  v=$(secret_value "$crok_env" "$key")
  if secret_usable "$v"; then return 1; fi
  return 0
}
