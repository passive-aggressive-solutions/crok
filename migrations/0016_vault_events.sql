-- Who stored / checked out / checked in, and when. Names come from "user".
create table if not exists vault_events (
  id serial primary key,
  file_id int not null references vault_files(id) on delete cascade,
  action text not null,
  user_id text not null,
  at timestamptz not null default now()
);
create index if not exists vault_events_file_idx on vault_events (file_id, at desc);

insert into vault_events (file_id, action, user_id, at)
select id, 'store', created_by, created_at from vault_files
where not exists (select 1 from vault_events e where e.file_id = vault_files.id);
