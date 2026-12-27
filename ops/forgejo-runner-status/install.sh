#!/bin/bash
# Install the runner status pusher on the Forgejo container (the Forgejo container). Run as root, from this folder.
# Idempotent. Creates no secret and starts nothing: add /etc/crok-runner-status/token and
# /etc/crok-runner-status/secret (mode 600), edit env, run --dry-run, then enable the service.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
install -d -m 755 /usr/local/lib/crok-runner-status
install -m 755 "$here/push.py" /usr/local/lib/crok-runner-status/push.py
install -d -m 700 /etc/crok-runner-status
[ -e /etc/crok-runner-status/env ] || install -m 644 "$here/env.example" /etc/crok-runner-status/env
install -m 644 "$here/crok-runner-status.service" /etc/systemd/system/crok-runner-status.service
systemctl daemon-reload
echo "installed. next: add token and secret (mode 600), edit /etc/crok-runner-status/env, then:"
echo "  set -a; . /etc/crok-runner-status/env; set +a; python3 /usr/local/lib/crok-runner-status/push.py --dry-run"
echo "  systemctl enable --now crok-runner-status"
