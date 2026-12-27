-- Files dropped onto a feedback note. The bytes stay with that note, in that shop.
-- A read joins the note and requires both shop ids to match the caller.
-- Deleting the note deletes the files. This does not alter projects, line
-- items, attachments, or any estimate table, so the published and accepted
-- freeze triggers do not run.
-- Caps match the shared one-request file size (8 MB), the mail send total
-- (16 MB), and the stored-file quantity (3). The app checks the same numbers
-- before the insert. These checks are the backstop.
-- 0156 is reserved. 0178 is unused. 0200 is profit basis. 0201 is hour labor
-- links. This is 0202.

create table if not exists feedback_files (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references feedback_items (id) on delete cascade,
  shop_id text not null,
  user_id text not null,
  filename text not null check (char_length(filename) between 1 and 180),
  content_type text not null check (char_length(content_type) between 1 and 160),
  size_bytes integer not null check (size_bytes between 1 and 8388608),
  data bytea not null check (octet_length(data) = size_bytes),
  created_at timestamptz not null default now()
);

create index if not exists feedback_files_item_idx on feedback_files (item_id, created_at);
create index if not exists feedback_files_shop_idx on feedback_files (shop_id, item_id);

create or replace function feedback_files_cap() returns trigger
language plpgsql
as $$
declare
  n int;
  total int;
  note_shop text;
begin
  select shop_id into note_shop from feedback_items where id = new.item_id;
  if note_shop is null or note_shop is distinct from new.shop_id then
    raise exception 'That note is not on this shop.';
  end if;
  select count(*)::int, coalesce(sum(size_bytes), 0)::int
    into n, total
    from feedback_files
   where item_id = new.item_id;
  if n > 3 then
    raise exception 'A note can have 3 files.';
  end if;
  if total > 16777216 then
    raise exception 'Files on a note stay under 16 MB together.';
  end if;
  return null;
end;
$$;

drop trigger if exists feedback_files_cap on feedback_files;
create trigger feedback_files_cap
  after insert on feedback_files
  for each row execute function feedback_files_cap();
