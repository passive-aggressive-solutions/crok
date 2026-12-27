#!/usr/bin/env bash
# Nightly logical backup of the Stalwart store. cron: 30 2 * * * root /usr/local/sbin/backup-stalwart.sh
set -euo pipefail
DEST=/var/backups/stalwart
KEEP_DAYS=14
STAMP=$(date +%F)
mkdir -p "$DEST" && chown stalwart:stalwart "$DEST"
TMP="$DEST/.export-$STAMP"
rm -rf "$TMP"
# RocksDB is single-writer: --export needs the service stopped (tested on 0.16.26).
# Expect ~1-2 minutes of downtime at 02:30; senders and the Cloudflare worker retry.
systemctl stop stalwart
trap 'systemctl start stalwart' EXIT
sudo -u stalwart /usr/local/bin/stalwart --config /etc/stalwart/config.json --export "$TMP"
systemctl start stalwart
trap - EXIT
tar -C "$DEST" -I 'zstd -T0 -10' -cf "$DEST/stalwart-$STAMP.tar.zst" ".export-$STAMP"
rm -rf "$TMP"
chmod 600 "$DEST/stalwart-$STAMP.tar.zst"
find "$DEST" -name 'stalwart-*.tar.zst' -mtime +$KEEP_DAYS -delete
# Off-site: same encrypted target as the Postgres backups, e.g.
# restic -r "$RESTIC_REPO" backup "$DEST/stalwart-$STAMP.tar.zst"
echo "backup ok: $DEST/stalwart-$STAMP.tar.zst"
