#!/bin/sh
# Install a config directory already fetched by fetch-sdxl-config.sh.
# Root owns the files. crok-image can read them and cannot write them.
# This script does not use the network.
# Usage: install-sdxl-config.sh /path/to/sdxl-config
set -eu
src=${1:-}
dest=/var/lib/crok-image/models/sdxl-config
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)

if [ -z "$src" ] || [ ! -d "$src" ]; then
  echo "Pass the directory produced by fetch-sdxl-config.sh" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to read the config list from worker.py" >&2
  exit 1
fi

files=$(python3 "$here/worker.py" --list-config)
missing=0
for rel in $files; do
  if [ ! -s "$src/$rel" ]; then
    echo "missing $rel" >&2
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  echo "SDXL config is incomplete. from_single_file will not fetch it. Re-run fetch-sdxl-config.sh on a machine that can reach the internet." >&2
  exit 1
fi

install -d -o root -g root -m 0755 /var/lib/crok-image/models
for rel in $files; do
  install -d -o root -g root -m 0755 "$dest/$(dirname "$rel")"
  install -o root -g root -m 0644 "$src/$rel" "$dest/$rel"
done
echo "installed $dest"
echo "root owns these files. crok-image can read them and cannot change them."
