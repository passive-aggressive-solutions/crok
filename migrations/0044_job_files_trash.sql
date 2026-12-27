-- Job files Trash: deletes become soft deletes. Additive and idempotent.
-- deleted_at/deleted_by: when and who. trash_batch groups the rows one delete took
-- (a folder, its subfolders and files). trash_root marks the row Trash lists.
-- folder_id/parent_id are left as they were, so Restore knows the original place.
alter table if exists field_folders add column if not exists deleted_at timestamptz;
alter table if exists field_folders add column if not exists deleted_by text;
alter table if exists field_folders add column if not exists trash_batch text;
alter table if exists field_folders add column if not exists trash_root boolean not null default false;
alter table if exists field_files add column if not exists deleted_at timestamptz;
alter table if exists field_files add column if not exists deleted_by text;
alter table if exists field_files add column if not exists trash_batch text;
alter table if exists field_files add column if not exists trash_root boolean not null default false;
do $$ begin
  if to_regclass('field_files') is not null then
    create index if not exists field_files_trash_idx on field_files (trash_batch) where deleted_at is not null;
  end if;
  if to_regclass('field_folders') is not null then
    create index if not exists field_folders_trash_idx on field_folders (trash_batch) where deleted_at is not null;
  end if;
end $$;
