-- Bronze, silver, and gold points for each company module.
-- Missing row means the built-in defaults. IT Admin saves a row to change them.
-- 0156 is reserved and unused. This file is 0173.
-- Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '2s';

create table if not exists badge_threshold (
  shop_id text not null,
  module_id text not null,
  bronze int not null,
  silver int not null,
  gold int not null,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (shop_id, module_id),
  constraint badge_threshold_order_chk check (
    bronze >= 1 and silver > bronze and gold > silver and gold <= 100000
  ),
  constraint badge_threshold_module_chk check (char_length(module_id) <= 40)
);

alter table badge_threshold enable row level security;
alter table badge_threshold force row level security;

drop policy if exists badge_threshold_shop on badge_threshold;
create policy badge_threshold_shop on badge_threshold
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
