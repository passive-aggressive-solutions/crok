# Module export contract

Phase 1 records which module owns each company table. The archive file is still one CROK company archive. Export, restore, and company reset still choose rows the same way, and they still write the same file.

The registry is `src/lib/company-archive-registry.ts`. The check is `src/lib/company-archive-registry.test.ts`, and it runs in the existing test shards.

## Register a table

When a migration adds a table, add one row in the same change. There is no migration for the registry itself. `0156` stays unused.

- Company data goes in `COMPANY_TABLES`. `owner` is an id from `MODULE_REGISTRY` in `src/lib/modules.ts`, or `core` when no module owns the table. Shipping's tables (`shipments` and the lines, packages, tracking, proof files, and the negative-stock log) are owned by `shipping`. Proof bytes are the `data` column. They have no expiry.
- List file-blob sources on that row. A `bytea` column is `store: "bytea"`. `storage_key` is `store: "disk"`. `volume_key` is `store: "volume"`. `host_id` is the volume object id when the row also has `volume_id`. On `field_files`, the object id is in `body` (`host:` plus the id) together with `volume_id`.
- Anything that is not one shop's data goes in `COMPANY_EXCLUDED` with a one-line reason. Sign-in sessions, authenticator secrets, tokens, Knox drops, the older encrypted shop drops, and migration bookkeeping belong there.
- `ai_access` stays `exportOnly`. The archive copies it. Restore and reset never delete it.

The test fails when a table in `migrations/*.sql` is neither owned nor excluded, or when a registry name is not a real table. It also fails when an owned table grows a `bytea` column, a `storage_key`, or a `volume_key` that the row does not list. `_migrations` is created by the migrator, so it is excluded even though no migration file creates it.

Export, restore, and reset read this registry. A table still has to be scoped to the shop (`shop_id`, then `user_id`, then a foreign key to a table that already has that scope) before a row is copied or wiped. Listing a table does not by itself put it in the file.

## Tables the exporter cannot scope yet

Eleven company tables are owned and marked `needsScope`. The exporter has no shop predicate for them, so phase 1 does not copy them and does not wipe them. That is the same result as before this registry.

- `employee_records` holds the rest of a person's details (phone, work address, emergency contact). Personal and home addresses are not stored. It has no foreign key to `employees`, so a row cannot be tied to one shop. `employees` itself is shop-scoped and is copied.
- `employee_groups` has no foreign key either.
- `job_cost_codes` has no foreign key to the job. `job_materials` and `time_segments` reference `job_cost_codes`, so they wait with it.
- `bid_upload_chunks` and `file_upload_chunks` are file pieces with no foreign key to the upload row.
- `hour_types` and `part_hours` store the shop in `company_id`. The exporter looks for `shop_id`, so those rows stay out.
- `estimate_hour_rates` has `project_id` and no foreign key to the project.
- `price_list_row_hours` has `row_id` and no foreign key to the price-list row.

A later phase can give these a predicate. This phase does not.

Tables that are not one shop's data stay in `COMPANY_EXCLUDED`. That includes the worker heartbeat, the host GPU lease, the fleet-wide demo counter, the install-wide patch notice, and the passkey and step-up tables that sit beside `shop_mfa`.

## Decisions that stay in force

- One company archive. There is no per-module file.
- The archive is the full company data, including people's details. Details that already scope to the shop are in the file. The unscoped rows above stay out until they can be tied to one shop.
- On production, file bytes go through the volume agent. Knox is not mounted on the app container.

## Later phases

1. A `schemaVersion` per module, and `manifest.modules` in the archive.
2. Volume-agent blob streaming, with a size estimate and a gate that requires twice the free space on prod the app container before a restore writes those bytes.
