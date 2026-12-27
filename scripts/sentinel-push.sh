#!/usr/bin/env bash
# Run on the Modalix DevKit (192.0.2.82).
# Reads Sentinel's Unix socket and posts the cache straight to CROK
# (https://crok.us.com/api/ingest). Installed as crok-sentinel.service/.timer.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$HERE/sentinel-push.py"
