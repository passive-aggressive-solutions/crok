-- Sealed sparse extract of an estimating workbook.
-- Additive. A batch staged before this migration keeps its hold row and has
-- no extract. Preview does not parse that hold.

create table if not exists estimating_workbook_extract (
  batch_id bigint primary key references shop_import_batches (id) on delete cascade,
  shop_id text not null,
  sealed bytea not null
);

alter table estimating_upload_sessions
  add column if not exists batch_id bigint;

create index if not exists estimating_upload_sessions_batch_idx
  on estimating_upload_sessions (shop_id, batch_id);
