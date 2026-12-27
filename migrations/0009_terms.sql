create table if not exists terms_docs (
  id serial primary key,
  user_id text not null,
  title text not null,
  body text not null default '',
  is_default boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists terms_docs_user_idx on terms_docs (user_id);

alter table projects add column if not exists terms_id int;
