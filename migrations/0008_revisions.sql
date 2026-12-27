create table if not exists estimate_revisions (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  rev int not null,
  status text not null default 'published',
  notes text not null default '',
  baseline double precision not null default 0,
  snapshot text not null default '{}',
  published_at timestamptz not null default now()
);
create unique index if not exists estimate_revisions_project_rev_idx
  on estimate_revisions (project_id, rev);
create index if not exists estimate_revisions_project_idx
  on estimate_revisions (project_id);
