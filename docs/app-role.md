# App role

Migration `0238` adds the login `crok_app`. The service and the worker use it. `crok migrate` stays on the owner role `crok`. `crok_app` is `NOBYPASSRLS`, `NOSUPERUSER`, `NOCREATEROLE`, `NOCREATEDB`, and `NOINHERIT`. It is not a member of `crok`, `crok_backup`, or `crok_restore`. It has `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on app tables and `USAGE`, `SELECT`, and `UPDATE` on sequences. It does not have `TRUNCATE` or `CREATE` on schemas. Sequence `UPDATE` is included because `nextval` needs it.

The migration creates the role `NOLOGIN` and does not set a password. PostgreSQL refuses `CREATE ROLE` inside a transaction, so the migrator runs that one statement by itself and only when the role is missing. A role that already exists keeps its `LOGIN` bit and its password. `crok` cannot create roles. On the database host, create the role as `postgres` before `crok migrate` if the migration connection is `crok`.

`0238` forces row security only on `public` tables that already have a policy. It does not force `graphile_worker`. That schema enables row security with no policies so the table owner can write. Forcing it denies every role, including the owner, and the worker cannot insert. `crok migrate` repeats a repair after the job-queue schema is created: force stays off, and `crok_app` gets `SELECT`, `INSERT`, `UPDATE`, and `DELETE` plus a policy named `crok_app_dml`.

`0156` stays reserved. `0178` stays unused.

## Runtime DDL

Request code does not create or alter tables. The old `ensure*` helpers only check that a migration already created the table (`requireTables` or `to_regclass`) and throw when it is missing. `scripts/no-runtime-ddl.test.mjs` allows DDL in `src/lib/db.ts` only, and that file creates `_migrations` on the embedded preview database before any migration can run. The Postgres app pool does not run it.

Those helpers are not given an owner connection. An owner connection on a request could `ALTER TABLE` again. Schema changes stay in `migrations/` and run as the owner during `crok migrate`.

There is no `SECURITY DEFINER` function in `migrations/`. New functions should be `SECURITY INVOKER`. Graphile Worker objects are created by `crok migrate` as the owner, after `0238` has set default privileges, so later tables in `graphile_worker` get the same DML grants. `crok_private` is not granted to `crok_app`.

## URLs

| File | Who reads it | What it is |
|---|---|---|
| `/etc/crok/env.d/database.env` | `crok.service`, `crok-worker`, the CLI | `DATABASE_URL` for `crok_app`. Mode 600, root. |
| `/etc/crok/migrate.url` | `crok migrate` and the service `ExecStartPre` | One line, the owner URL. Mode 600, root. `env.d` does not load it. |

`ExecStartPre` is prefixed with `+`, so it runs as root and can read the owner file. The app process stays user `crok` and does not receive that URL.

`DATABASE_OWNER_URL` in the migrate process overrides the file. Do not put it in `env.d`. The app pool never reads it.

When neither the variable nor the file is set, migrate uses `DATABASE_URL` and prints a warning that does not include the URL. `crok doctor` reports the same warning. An install keeps running on the owner login until the files are set and the service is restarted.

## Local install

`crok setup db` and `crok setup app-role` create the role, store the app URL, and store the owner URL. A second run keeps the password. `crok setup app-role --rotate` replaces it and does not print it. The password is passed to Postgres on stdin.

A machine with no local Postgres does not change `DATABASE_URL`. Create the role on the database host first.

## Database host

As `postgres`, before migrate, if the role is not already there:

```sql
CREATE ROLE crok_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT NOREPLICATION;
```

`pg_hba.conf`, next to the existing lines. Do not widen the address.

The address is the app host for that environment. Production app the app container is `192.0.2.32`. Staging app the staging container is `192.0.2.34`. Do not put the production address on the staging database.

```text
hostssl crok crok_app 192.0.2.32/32 scram-sha-256
hostssl crok crok_app 192.0.2.34/32 scram-sha-256
```

Use the first line on the production database and the second line on the staging database. Do not install both on one database. Do not widen either line.

Reload. Set the password with a client-side SCRAM verifier on stdin, the same way as `crok_backup` in `docs/self-host-prod.md`. Do not put the password on a command line. Then `ALTER ROLE crok_app LOGIN` only after that verifier is set. On a local `crok setup db` the installer does this with a hex password on stdin.

Do not grant `crok` to `crok_app`. Do not grant `BYPASSRLS`.

## Doctor

`sudo crok doctor` prints:

- the runtime role
- whether that role owns a table
- whether it has `BYPASSRLS` or is a superuser
- whether `FORCE ROW LEVEL SECURITY` is on for every table that has row security
- whether a public table has no row security at all and is not on the legacy list in `scripts/rls-baseline.mjs`

A missing owner URL, or a runtime role that still owns tables, is a warning. `BYPASSRLS`, a superuser, membership in `crok` / `crok_backup` / `crok_restore`, a table `crok_app` owns, a loose mode on `migrate.url`, row security without `FORCE`, or a table with no row security that is not on the legacy list fails the check. The URL is not printed.

The legacy list holds the tables that predate this rule. Code on those tables filters `shop_id` in each query. The list only shrinks. A new table gets a shop policy with `FORCE` (`shop_id = current_setting('crok.shop_id', true)`), or an install policy when it has no shop (see `pipeline_live_events` in `0261`). `scripts/rls-baseline.test.mjs` fails CI when a migration adds a table without row security.

## Backup, restore, and pgBackRest

Dump stays `crok_backup`. `crok restore` still loads schema with `--role=crok` and table data as the `postgres` operating-system user on a loopback database, and as `crok` on a remote database. It does not use `crok_app`. pgBackRest on the database host is unchanged and must not be pointed at `crok_app`. A restore of the logical dump still runs as the owner so row security does not hide rows.

In-app restore (company, file, volume, catalog) stays behind the MFA step-up gate. This change does not add a bypass.

## Cutover

1. Take a backup.
2. On the database host, create `crok_app` as above and add the `pg_hba` line. Reload.
3. Install the package, or run `crok migrate` as the owner. The grants are in `0238`.
4. Set the password. Write `/etc/crok/env.d/database.env` mode 600 with `DATABASE_URL` for `crok_app`. Write `/etc/crok/migrate.url` mode 600 with the owner URL. Remove the owner URL from any file under `env.d`.
5. `sudo systemctl restart crok crok-worker`
6. `sudo crok doctor`

## Rollback

Point `DATABASE_URL` back at the owner login and restart `crok` and `crok-worker`. Leave `crok_app` in place. Do not grant it to `crok`.

Or reinstall the previous package and restore the pre-upgrade dump (`crok update rollback --yes`, or `crok restore FILE --yes`). That restore drops relations the dump does not contain, including a drawing table from `0239` or `0240` and that table's indexes and row-security policies. Do not drop those tables by hand first. `--yes` is the confirmation. Without it, rollback exits 1 and changes nothing. Restore stays on the owner path above. The in-app restore still asks for the step-up method.
