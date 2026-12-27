-- CROK Vault takes any file type. A CAD Manager may block extensions in Vault Settings.
-- Null means the built-in list (executables and scripts). An empty array blocks nothing.
-- The server enforces the list on every store, check-in, Add batch, and import.
-- 0246 stays with the unmerged module API. 0251 is QC and NCR. This file is 0252.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0252_vault_blocked_extensions.sql. crok migrate does not run it.
-- Low risk: one nullable column on drawing_vault_settings. No data is rewritten.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table drawing_vault_settings add column if not exists blocked_extensions text[];
alter table drawing_vault_settings drop constraint if exists drawing_vault_settings_blocked_check;
alter table drawing_vault_settings add constraint drawing_vault_settings_blocked_check
  check (blocked_extensions is null or cardinality(blocked_extensions) <= 60);
