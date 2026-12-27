#!/bin/sh
# Download the SDXL diffusers config (text and JSON only) on a machine that can
# reach the internet. Do not run this on the GPU container. Copy the directory in and
# install it with install-sdxl-config.sh. The worker will not fetch these files.
# Usage: fetch-sdxl-config.sh [dest-dir]
set -eu
dest=${1:-./sdxl-config}
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
repo=https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required on the download machine" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to read the config list from worker.py" >&2
  exit 1
fi

files=$(python3 "$here/worker.py" --list-config)
if [ -z "$files" ]; then
  echo "worker.py did not list any SDXL config files" >&2
  exit 1
fi

mkdir -p "$dest"
for rel in $files; do
  case $rel in
    *.safetensors|*.bin|*.ckpt|*.msgpack|*.onnx|*.onnx_data|*.xml)
      echo "refusing to download a weight file: $rel" >&2
      exit 1
      ;;
  esac
  mkdir -p "$dest/$(dirname "$rel")"
  echo "fetch $rel"
  curl -fL --retry 3 --retry-delay 2 -o "$dest/$rel" "$repo/$rel"
  if [ ! -s "$dest/$rel" ]; then
    echo "empty download: $rel" >&2
    exit 1
  fi
done
echo "SDXL config is in $dest"
echo "Copy that directory onto the GPU container and run install-sdxl-config.sh. Do not fetch it there."
