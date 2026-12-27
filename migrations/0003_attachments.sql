create table if not exists attachments (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  filename text not null,
  content_type text not null default 'application/octet-stream',
  size int not null default 0,
  is_text boolean not null default false,
  data bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists attachments_project_idx on attachments (project_id);
create index if not exists attachments_user_idx on attachments (user_id);
