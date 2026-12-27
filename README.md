# CROK

**Status: `v1.0-beta`** — **Production-ready:** Estimating, Sandbox, Diagnostics. Other modules are in **Beta** (implemented and usable, not yet battle-tested end-to-end in full production).

CROK is a self-hosted, open-source ERP and business operations platform. It covers estimating, CRM, projects, manufacturing, inventory, financials, time, the document vault, mail, and local AI, and it runs on your own server. There is no subscription lock-in.

Source: [github.com/passive-aggressive-solutions/crok](https://github.com/passive-aggressive-solutions/crok)

## Module status

### Production-ready

- **Estimating** — Full estimate builder, sections, prints, and proposals, used end-to-end in real production work.
- **Sandbox** — Isolated staging and file-drop workspace, proven in daily production use.
- **Diagnostics** — System health, status, and operational checks, proven in production.

### Beta

- **CRM** — Account, contact, and lead tracking; functional, still being validated through full sales cycles.
- **Projects & Field Jobs** — Project tracking, scheduling, and job management; built out, not yet run end-to-end across full project lifecycles.
- **Manufacturing** — Work orders, QC checks, NCRs, and shipping; recently built and under active testing.
- **Inventory & Purchasing** — Stock tracking, receiving, and purchase requests; implemented, awaiting full real-world workflow validation.
- **Financials, Time & Approvals** — Time tracking, expenses, and approval flows; working in staging, not yet exercised end-to-end in production.
- **Document Vault, Office Files & Mail** — Local file storage, document editing, and integrated mail; functional, still undergoing live operational testing.
- **Optional Local AI** — Self-hosted AI integration on hardware you control; experimental and evolving.

## Security and architecture

- PostgreSQL is the system of record.
- Sign-in is local by default, with passkey/WebAuthn and TOTP authenticator MFA. SMS codes are not used.
- Files that enter through an upload or open-file dialog are virus-scanned by a self-hosted scanner before they are accepted.
- The app is local-first: data, files, and backups stay on the machine you run.

## Quick start with Docker Compose

Requires Docker with Compose, and a copy of this repository.

```bash
cp .env.example .env
```

Edit `.env`:

- Set `BETTER_AUTH_SECRET` to a long random value. Do not leave `CHANGE_ME`.
- Add `POSTGRES_PASSWORD` with a long random value. Compose builds `DATABASE_URL` from it.
- Set `BETTER_AUTH_URL` to the URL people will use, for example `http://localhost:3000` for a local trial.

```bash
docker compose up --build
```

The app listens on port 3000. The container applies database migrations on start.

Create the owner account:

```bash
docker compose exec app node scripts/crok-admin.mjs admin create-owner --email owner@example.com --confirm owner@example.com
```

Use your own owner email. Open the printed link, set a password, and enroll an authenticator or passkey.

## Quick start with the Debian/Ubuntu package

The supported installer is the `.deb` for Debian 12/13 and Ubuntu 24.04. Details are in [packaging/README.md](packaging/README.md).

```bash
packaging/build-deb.sh
sudo sh packaging/bootstrap.sh --deb ./packaging/out/crok_<version>_amd64.deb
```

The package installs the app under `/opt/crok`, creates `/etc/crok/crok.env` from the template, sets up local PostgreSQL, and runs migrations when the service starts. Required settings include `DATABASE_URL` and `BETTER_AUTH_SECRET`. See [`.env.example`](.env.example).

Create the owner:

```bash
sudo crok admin create-owner --email owner@example.com --confirm owner@example.com
```

## Development and testing

Node.js 22.14 or newer.

```bash
npm ci
npm run dev
npm run typecheck
npm test
npm run build
```

`npm run dev` serves the app on port 8080. `npm run typecheck` runs `tsc --noEmit`. `npm test` runs the script tests and the listed unit tests.

## License

CROK is released under the [MIT License](LICENSE). Copyright (c) 2026 Passive Aggressive Solutions LLC.

Commercial migration and integration services are available for businesses adopting CROK.

Built by Passive Aggressive Solutions LLC — also behind the engineering workplace comic [PhDoug](https://phdoug.com).
