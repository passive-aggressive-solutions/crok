#!/bin/sh
# crok.service ExecStartPre. systemd starts this with "+" so it is root and
# can read /etc/crok/migrate.url. The app process is still user crok and does
# not get that file. The owner URL is not printed.
set -eu
url_file=/etc/crok/migrate.url
if [ -r "$url_file" ]; then
  DATABASE_OWNER_URL=$(awk 'NF && $1 !~ /^#/ { print; exit }' "$url_file")
  export DATABASE_OWNER_URL
fi
cd /opt/crok/app
exec /opt/crok/bin/crok-node /opt/crok/app/scripts/migrate.mjs
