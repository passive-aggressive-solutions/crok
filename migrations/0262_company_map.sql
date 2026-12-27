-- Company map. Additive only. Three new tables, each shop scoped with
-- forced row security. Nothing here reads or changes an existing table.
--
-- company_map_geo      Cached coordinates for an office, a job worksite, or a
--                      CRM prospect. Keyed by (shop, kind, record id). The
--                      address the point came from is kept so a changed
--                      address is looked up again. A hand-placed pin
--                      (source = 'manual') is never replaced by the geocoder.
-- company_map_favorites Places people in the company recommend: a restaurant,
--                      a hotel, a supplier counter. Who added it is kept.
-- company_map_ratings  One rating (1 to 5 stars) per person per favorite. The
--                      app averages them. A person writes only their own row.
--
-- 0261 is claimed by an open pull request. 0156 is reserved. 0178 is unused.
-- This file is 0262.
--
-- Down path: migrations/down/0262_company_map.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists company_map_geo (
  shop_id text not null,
  kind text not null,
  ref text not null,
  lat double precision,
  lng double precision,
  address text not null default '',
  source text not null default 'geocoder',
  status text not null default 'found',
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (shop_id, kind, ref),
  constraint company_map_geo_kind_chk check (kind in ('office', 'job', 'prospect')),
  constraint company_map_geo_source_chk check (source in ('geocoder', 'manual')),
  constraint company_map_geo_status_chk check (status in ('found', 'not_found')),
  constraint company_map_geo_ref_len check (char_length(ref) between 1 and 80),
  constraint company_map_geo_addr_len check (char_length(address) <= 600),
  constraint company_map_geo_point_chk check (
    (status = 'not_found' and lat is null and lng is null)
    or (status = 'found' and lat between -90 and 90 and lng between -180 and 180)
  )
);

create table if not exists company_map_favorites (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  name text not null,
  category text not null default 'other',
  address text not null default '',
  notes text not null default '',
  lat double precision not null,
  lng double precision not null,
  created_by text not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint company_map_fav_name_len check (char_length(btrim(name)) between 1 and 120),
  constraint company_map_fav_category_chk check (
    category in ('restaurant', 'hotel', 'coffee', 'fuel', 'supplier', 'parking', 'other')
  ),
  constraint company_map_fav_addr_len check (char_length(address) <= 300),
  constraint company_map_fav_notes_len check (char_length(notes) <= 2000),
  constraint company_map_fav_point_chk check (lat between -90 and 90 and lng between -180 and 180)
);

create index if not exists company_map_favorites_shop_idx on company_map_favorites (shop_id, category, name);

create table if not exists company_map_ratings (
  shop_id text not null,
  favorite_id uuid not null references company_map_favorites (id) on delete cascade,
  user_id text not null,
  user_name text not null default '',
  stars smallint not null,
  comment text not null default '',
  updated_at timestamptz not null default now(),
  primary key (favorite_id, user_id),
  constraint company_map_rating_stars_chk check (stars between 1 and 5),
  constraint company_map_rating_comment_len check (char_length(comment) <= 500)
);

create index if not exists company_map_ratings_shop_idx on company_map_ratings (shop_id, favorite_id);

alter table company_map_geo enable row level security;
alter table company_map_geo force row level security;
drop policy if exists company_map_geo_shop on company_map_geo;
create policy company_map_geo_shop on company_map_geo
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table company_map_favorites enable row level security;
alter table company_map_favorites force row level security;
drop policy if exists company_map_favorites_shop on company_map_favorites;
create policy company_map_favorites_shop on company_map_favorites
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

-- Everyone in the shop reads every rating. A person inserts, changes, or
-- removes only their own. Removing a favorite removes its ratings through
-- the foreign key.
alter table company_map_ratings enable row level security;
alter table company_map_ratings force row level security;
drop policy if exists company_map_ratings_read on company_map_ratings;
create policy company_map_ratings_read on company_map_ratings
  for select
  using (shop_id = current_setting('crok.shop_id', true));
drop policy if exists company_map_ratings_insert on company_map_ratings;
create policy company_map_ratings_insert on company_map_ratings
  for insert
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
drop policy if exists company_map_ratings_update on company_map_ratings;
create policy company_map_ratings_update on company_map_ratings
  for update
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
drop policy if exists company_map_ratings_delete on company_map_ratings;
create policy company_map_ratings_delete on company_map_ratings
  for delete
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
