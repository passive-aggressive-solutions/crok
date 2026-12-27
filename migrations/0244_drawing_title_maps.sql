-- Shop title-block tag map for drawing import.
-- An empty mapping means the built-in tags. enabled false skips dwg2dxf during planning.
-- 0156 is reserved. 0178 is unused. 0243 is the vault structure. This is 0244.
--
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists drawing_title_maps (
  shop_id text primary key,
  enabled boolean not null default true,
  mapping text not null default '',
  updated_at timestamptz not null default now(),
  constraint drawing_title_maps_mapping_check check (char_length(mapping) <= 8000)
);

alter table drawing_title_maps enable row level security;
alter table drawing_title_maps force row level security;
drop policy if exists drawing_title_maps_shop on drawing_title_maps;
create policy drawing_title_maps_shop on drawing_title_maps
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
