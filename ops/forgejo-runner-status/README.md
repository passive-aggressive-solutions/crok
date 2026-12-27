# Forgejo runner status pusher

Runs on the Forgejo container only. It reads runner state with a read-only admin-scoped
Forgejo token and sends CROK a signed list of `{name, status, busy, last_online}`.
CROK holds only the shared HMAC secret (`CROK_RUNNER_STATUS_SECRET`), never a Forgejo token.
See `docs/pipeline-live.md` ("Runner status feed") for the full set-up and the PR for the exact steps.

- `push.py`: Python 3 standard library only, loop service. `--dry-run` reads Forgejo and prints runner names and states, sends nothing, needs no secret.
- `crok-runner-status.service`: systemd unit, runs every 10 s (INTERVAL), restarts on failure.
- `env.example`: non-secret settings. The token and secret live in their own root-only files.
- `install.sh`: copies the files into place. Creates no secret and starts nothing.
