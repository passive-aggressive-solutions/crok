# CROK

CROK is a self-hosted, open-source ERP and business operations platform. It covers CRM, estimating, projects, manufacturing, inventory, financials, time, the document vault, mail, and local AI, and it runs on your own server. There is no subscription lock-in.

Source: [github.com/passive-aggressive-solutions/crok](https://github.com/passive-aggressive-solutions/crok)

## What it includes

- CRM, estimates, jobs, and proposals
- Projects, manufacturing, inventory, and purchasing
- Financials, time, and approvals
- Document vault, office files, and mail
- Optional local AI on hardware you control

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
