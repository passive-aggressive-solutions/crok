#!/bin/sh
set -eu
if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL is not set" >&2
  exit 1
fi
if [ -z "${BETTER_AUTH_SECRET:-}" ] || [ "${BETTER_AUTH_SECRET}" = "CHANGE_ME" ]; then
  echo "Set BETTER_AUTH_SECRET to a long random value before starting CROK" >&2
  exit 1
fi
node scripts/migrate.mjs
exec node .output/server/index.mjs
