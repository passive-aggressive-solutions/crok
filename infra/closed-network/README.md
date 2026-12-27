# Closed-network kit

Scripts that let a CROK install and its local AI coder run with no internet connection.
Every script is a **dry run by default** and only prints its plan. The runbook is
[docs/closed-network-kit.md](../../docs/closed-network-kit.md).

| Script | Default | With a flag |
|---|---|---|
| `build-offline-bundle.sh` | prints the plan | `--apply --out DIR` builds the bundle on a connected build host |
| `seed-verdaccio.sh` | prints the plan | `--apply --storage DIR` fills a Verdaccio npm mirror |
| `check-model-gateway.sh` | prints the plan | `--run` checks the local model gateway (read-only) |
| `verify-no-egress.sh` | prints the plan | `--run` proves no outbound connection is needed (read-only) |

`verdaccio/config.yaml` is the closed-network mirror config (no uplink).
`verdaccio/config.seed.yaml` is for seeding on a connected host only.
Everything here is open source: npm, Verdaccio (MIT), skopeo (Apache-2.0), Ollama (MIT), iproute2, util-linux.
