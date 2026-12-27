-- Drawing revision workflow, soft-deleted revisions, job close, and purge captures.
-- A purge copies the rows into drawing_purge_capture before it deletes them.
-- That table is company data, so a later company archive includes the capture.
-- 0156 is reserved. 0178 is unused. 0240 is the upload session. This is 0241.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table drawing_revisions add column if not exists revision_status text not null default 'draft';
alter table drawing_revisions drop constraint if exists drawing_revisions_status_check;
alter table drawing_revisions add constraint drawing_revisions_status_check
  check (revision_status in ('draft', 'review', 'approved', 'issued', 'superseded'));

alter table drawing_revisions add column if not exists deleted_at timestamptz;
alter table drawing_revisions add column if not exists deleted_by text;

alter table field_jobs add column if not exists closed_at timestamptz;

create table if not exists drawing_purge_capture (
  id bigserial primary key,
  shop_id text not null,
  captured_at timestamptz not null default now(),
  captured_by text not null default '',
  payload text not null
);

create index if not exists drawing_purge_capture_shop_idx
  on drawing_purge_capture (shop_id, captured_at desc);

alter table drawing_purge_capture enable row level security;
alter table drawing_purge_capture force row level security;
drop policy if exists drawing_purge_capture_shop on drawing_purge_capture;
create policy drawing_purge_capture_shop on drawing_purge_capture
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
