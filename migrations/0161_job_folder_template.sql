-- Shop folder template for a new job.
-- Starter file bytes live on the files host (Knox, the files container), the same place a
-- job upload goes. This table keeps the host id, checksum, type, and size.
-- It does not keep a bytea copy. 0156 stays unused.

alter table industry_seed_docs add column if not exists content_type text not null default 'text/plain';
alter table industry_seed_docs add column if not exists size int not null default 0;
alter table industry_seed_docs add column if not exists host_id text;
alter table industry_seed_docs add column if not exists sha256 text;
alter table industry_seed_docs add column if not exists volume_id int;
alter table industry_seed_docs drop column if exists data;

alter table industry_seed_custom drop constraint if exists industry_seed_custom_kind_check;
alter table industry_seed_custom
  add constraint industry_seed_custom_kind_check check (kind in ('codes', 'docs', 'folders'));

create table if not exists industry_seed_folders (
  id serial primary key,
  shop_id text not null,
  industry text not null check (char_length(industry) between 1 and 200),
  name text not null check (char_length(name) between 1 and 200),
  locked boolean not null default false,
  sort_order int not null default 0
);
create unique index if not exists industry_seed_folders_uq
  on industry_seed_folders (shop_id, lower(industry), lower(name));
