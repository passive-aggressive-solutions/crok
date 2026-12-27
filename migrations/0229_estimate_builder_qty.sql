-- Quantity on a builder block. Save writes this onto the estimate line.
-- Hours and price stay on the line, the same way Add line stores them.
-- This file only adds a column and a check. It does not delete rows.
-- Re-running is safe: ADD COLUMN uses IF NOT EXISTS, and the check is
-- dropped before it is added.
-- estimate_builder_items is already in src/lib/company-archive-registry.ts.
-- Export reads columns from the database, so qty is included.
-- Rollback, after a dump restore if any block qty is not 1:
--   alter table estimate_builder_items drop constraint if exists estimate_builder_items_qty_chk;
--   alter table estimate_builder_items drop column if exists qty;
-- 0156 is reserved. 0178 is unused. 0228 is the builder. This is 0229.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table estimate_builder_items add column if not exists qty double precision not null default 1;

alter table estimate_builder_items drop constraint if exists estimate_builder_items_qty_chk;
alter table estimate_builder_items add constraint estimate_builder_items_qty_chk check (qty > 0);
