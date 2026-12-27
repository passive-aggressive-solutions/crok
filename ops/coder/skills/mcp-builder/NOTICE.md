# Modifications

This folder started from the upstream `mcp-builder` skill at commit `ca45fc496a3436251f191354091d557da31c15b5` (Apache-2.0). `LICENSE.txt` is the upstream license.

Local changes:

- Instructions read `docs/snapshots/` and `reference/`. They do not fetch pages.
- `scripts/evaluation.py` only prints questions. The previous harness imported packages that are not installed and called a hosted model. `scripts/connections.py` and `scripts/requirements.txt` were removed with it.
- `reference/evaluation.md` no longer tells anyone to install those packages or set a model credential.
- Pinned snapshots are listed in `docs/SOURCES.md`. A few example model ids in the specification sampling page were renamed `local-coder`.
