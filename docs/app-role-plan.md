# App role plan

Landed in migration `0238`. Operator steps, the runtime-DDL choice, and rollback are in [app-role.md](app-role.md). This file stays the design. `0124` is unchanged.

Design note below. It described the hole while the app still connected as `crok`.

## The hole

`crok` owns the tables it uses, including the shop-scoped tables that have `FORCE ROW LEVEL SECURITY`. Force makes the owner's own `SELECT`, `INSERT`, `UPDATE`, and `DELETE` obey the shop policy. It does not take ownership away.

The owner of a table can turn that force off:

```sql
ALTER TABLE ai_access NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_access DISABLE ROW LEVEL SECURITY;
```

No superuser and no `BYPASSRLS` is required for those statements. A bug or a SQL injection in the app process can run them, then read or write every shop. `BYPASSRLS` on `crok` would be a wider hole. This one is already present because `crok` is the owner.

Policies key off `crok.shop_id` and `crok.user_id`, not off the role name. A non-owner role with the same session settings still sees only its shop, and it cannot issue `ALTER TABLE`.

## Proposed roles

| Role | Who connects | Attributes | Rights |
|---|---|---|---|
| `crok` | `crok migrate` and other root CLI jobs only | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT` | Remains the owner. Not the app login. |
| `crok_app` | `crok.service` and `crok-worker` | `LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT` | `CONNECT`, `USAGE` on schemas, `SELECT` / `INSERT` / `UPDATE` / `DELETE` on tables, `USAGE` / `SELECT` / `UPDATE` on sequences. No `CREATE` on schemas. No `TRUNCATE` unless a checked job needs it. No membership in `crok`, `crok_backup`, or `crok_restore`. |
| `crok_backup` | nightly dump | already dump-only, `BYPASSRLS` | Unchanged by this plan. |
| `crok_restore` | explicit restore | already separate | Unchanged by this plan. |

`crok_app` must not be able to `SET ROLE crok`. `GRANT crok TO crok_app` is forbidden. `crok_app` must not own tables, sequences, views, or functions. A `SECURITY DEFINER` function owned by `crok` runs as the owner and skips row security unless the function sets `row_security` and a shop id itself. Those functions have to be listed and reviewed before the cutover. New ones should be `SECURITY INVOKER`.

## Migration path

Do this as its own change, after `0124` has landed or been skipped on that host. Do not fold it into the AI-table migration. `crok` cannot create roles. The steps run as `postgres` on the database container, then the app host's URL changes.

1. Create `crok_app` with no password in the `CREATE ROLE` statement. Set the password the same way as `crok_backup`: a client-side SCRAM verifier on stdin, nothing on `argv`, nothing printed.
2. `pg_hba.conf`: production app the app container uses `hostssl crok crok_app 192.0.2.32/32 scram-sha-256`. Staging app the staging container uses `192.0.2.34/32` instead. Do not copy the production address onto staging. Do not widen the address. Reload. See [app-role.md](app-role.md).
3. `GRANT CONNECT ON DATABASE crok TO crok_app`.
4. For every non-system schema owned by `crok`, or owned by `pg_database_owner` when `crok` owns the database (that includes `public` and `graphile_worker`): `GRANT USAGE ON SCHEMA`, `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES`, `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES`.
5. `REVOKE CREATE ON SCHEMA public FROM PUBLIC` if it is still granted, and do not grant `CREATE` to `crok_app`.
6. `ALTER DEFAULT PRIVILEGES FOR ROLE crok` so tables and sequences created later by migrations get the same DML grants. One global default, or one default per schema. A default that names only `public` misses `graphile_worker`.
7. Put the new URL in `/etc/crok/env.d/database.env` as `DATABASE_URL`, mode and ownership unchanged. Keep a copy of the owner URL for migrations in a root-only file that `env.d` does not load, for example `/etc/crok/migrate.url` mode 600 `root:root`. `crok migrate` reads that file. The service and the worker do not.
8. Restart `crok` and `crok-worker`.
9. Confirm, as `crok_app`: a shop-scoped read with `crok.shop_id` unset returns no rows; the same read with the shop set returns that shop; `ALTER TABLE … NO FORCE ROW LEVEL SECURITY` fails with permission denied; `SET ROLE crok` fails; `CREATE TABLE` fails.
10. Confirm, as `postgres`: `rolbypassrls` is false for `crok` and `crok_app`; neither is a superuser; they are not members of each other.

Rollback is point `DATABASE_URL` back at `crok` and restart. Leave `crok_app` in place. Do not grant it to `crok`.

## Risks

- **Runtime DDL.** Anything the app still creates (a table, a sequence, a temporary object that outlives the session) would be owned by `crok_app`, and that owner could turn row security off for that object. The cutover is unsafe until a search shows the app role never runs `CREATE`. Migrations stay on `crok`.
- **Security definer.** Functions and triggers that run as `crok` bypass the new boundary. They need an inventory. Graphile Worker functions are in this set.
- **Missing grants.** A new schema or a new table whose default privileges were not updated fails the next request with permission denied, not with a cross-shop read. That is the safe failure. Doctor should grow a check that `crok_app` has DML and does not have `CREATE`, in the same change that switches the URL.
- **Sequences.** `nextval` needs `UPDATE` as well as `USAGE`. Forgetting `UPDATE` breaks inserts and looks like an application bug.
- **Workers and jobs.** `crok-worker` uses the same `DATABASE_URL`. Both processes must move together. A worker left on `crok` can still disable row security.
- **Backup and restore.** Dump stays `crok_backup`. Restore stays `crok_restore` for table data and `crok` for schema. Do not point either URL at `crok_app`. `crok_app` must not bypass row security, so it cannot be the dump login.
- **Extensions.** Objects owned by `postgres` or an extension owner are not covered by grants on schemas `crok` owns. `pg_stat_statements` and similar need a separate look so the app can still read what it reads today.
- **Password handling.** The owner URL is a second secret. It must not be in `env.d`, must not be printed, and must not be passed on `argv`. The same SCRAM-on-stdin rule as the backup login applies.
- **Partial cutover.** If the URL flips before the grants exist, the app cannot read or write. Take a backup first. The owner URL remains the way back.
- **AI tables.** `0124` and any later AI-library migration stay owned by their own change. This plan does not alter those tables and does not assume their final shape. When they exist, they are included only because the grant loop is "every schema `crok` owns," not because this document migrates them.

## What not to do

Do not give `crok_app` `BYPASSRLS` to "make the policies easier." Do not keep the app on `crok` and rely on a comment that nobody will run `ALTER TABLE`. Do not put both URLs in the same env file. Do not implement this plan in the same release as an unrelated schema rewrite.
