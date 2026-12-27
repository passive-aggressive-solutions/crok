#!/bin/sh
# No-argument installer the deploy user is allowed to sudo.
# The forced-command gate has already checked the checksum and placed the
# package at a fixed path. This script accepts no arguments so sudoers can
# pin the exact command.
set -eu
DEB=/var/lib/crok/incoming/crok.deb
[ "$(id -u)" = 0 ] || { echo "crok deploy-apply: run as root." >&2; exit 1; }
[ $# -eq 0 ] || { echo "crok deploy-apply: takes no arguments." >&2; exit 2; }
[ -f "$DEB" ] || { echo "crok deploy-apply: missing $DEB" >&2; exit 1; }
set +e
/usr/bin/crok update --deb "$DEB" --yes
rc=$?
set -e
rm -f "$DEB"
exit "$rc"
