#!/bin/sh
# Place an already-downloaded weight file on the GPU container after the checksum matches.
# nftables should still block egress. Do not curl the file from here.
# Usage: install-model.sh /path/to/sd_xl_base_1.0.safetensors
set -eu
src=${1:-}
dest_dir=/var/lib/crok-image/models
dest=$dest_dir/sd_xl_base_1.0.safetensors
expect=31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b
expect_bytes=6938078334
name=$(basename "$src")

if [ -z "$src" ] || [ ! -f "$src" ]; then
  echo "Pass the path to sd_xl_base_1.0.safetensors" >&2
  exit 1
fi
case $name in
  *dev*|*DEV*)
    echo "Refusing $name. FLUX.1-dev is not allowed." >&2
    exit 1
    ;;
esac
if [ "$name" != "sd_xl_base_1.0.safetensors" ]; then
  echo "This installer only places sd_xl_base_1.0.safetensors (got $name)." >&2
  exit 1
fi

python3 - "$src" "$expect_bytes" <<'PY'
import os, sys
src, need = sys.argv[1], int(sys.argv[2])
st = os.statvfs("/")
total = st.f_blocks * st.f_frsize
free = st.f_bavail * st.f_frsize
used = 0 if total <= 0 else (total - free) / total
print("rootfs used %.1f%%  free %.1f GiB" % (used * 100, free / (1024 ** 3)))
if used >= 0.90 or free < need + 2 * 1024 ** 3:
    sys.exit("block: rootfs is at or over 90%, or there is not enough free space for SDXL plus 2 GiB spare")
if used >= 0.70:
    print("WARNING: rootfs is at or over 70% of 500G. Do not add FLUX weights.")
PY

got=$(sha256sum "$src" | awk '{print $1}')
if [ "$got" != "$expect" ]; then
  echo "checksum mismatch" >&2
  echo "got    $got" >&2
  echo "expect $expect" >&2
  exit 1
fi
size=$(wc -c < "$src" | tr -d ' ')
if [ "$size" != "$expect_bytes" ]; then
  echo "size mismatch: $size (expect $expect_bytes)" >&2
  exit 1
fi

install -d -o root -g root -m 0755 "$dest_dir"
install -o root -g root -m 0644 "$src" "$dest"
echo "installed $dest"
sha256sum "$dest"
