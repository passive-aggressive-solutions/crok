-- Company software library: catalog rows, package files, and a download log.
-- License keys and activation codes are not columns. Do not add them.
-- 0156 is reserved and unused. 0162 is left unused. This file is 0164.
-- Additive only. Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '2s';

create table if not exists software_item (
  id bigserial primary key,
  shop_id text not null,
  slug text not null default '',
  name text not null,
  vendor text not null default '',
  platform text not null,
  version text not null default '',
  category text not null,
  license_kind text not null,
  license_name text not null default '',
  homepage_url text not null default '',
  description text not null default '',
  notes text not null default '',
  status text not null default 'current',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists software_item_shop_slug_idx
  on software_item (shop_id, slug) where slug <> '';

create index if not exists software_item_shop_idx on software_item (shop_id, status);

create table if not exists software_item_role (
  item_id bigint not null references software_item (id) on delete cascade,
  role_slug text not null,
  primary key (item_id, role_slug)
);

create table if not exists software_file (
  id bigserial primary key,
  shop_id text not null,
  item_id bigint not null references software_item (id) on delete cascade,
  filename text not null,
  size_bytes bigint not null,
  sha256 text not null,
  volume_id int,
  volume_key text,
  uploaded_by text not null default '',
  uploaded_at timestamptz not null default now(),
  checksum_note text not null default ''
);

create index if not exists software_file_item_idx on software_file (item_id);

create table if not exists software_download (
  id bigserial primary key,
  shop_id text not null,
  item_id bigint not null,
  file_id bigint not null,
  item_name text not null default '',
  filename text not null default '',
  user_id text not null,
  downloaded_at timestamptz not null default now()
);

create index if not exists software_download_shop_idx
  on software_download (shop_id, downloaded_at desc);

create table if not exists software_upload (
  id text primary key,
  shop_id text not null,
  user_id text not null,
  item_id bigint not null,
  filename text not null,
  total_bytes bigint not null,
  next_offset bigint not null default 0,
  volume_id int not null,
  volume_key text not null,
  created_at timestamptz not null default now()
);

create table if not exists software_catalog_seed (
  shop_id text primary key,
  seeded_at timestamptz not null default now()
);
