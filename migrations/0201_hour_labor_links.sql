-- Each hour type on Lists / Labor points at one labor line for this shop.
-- A draft multiplies those stored hours by that line's unit cost.
-- EN, SH, and SU/DB keep the imported estimating rate until a line is linked.
-- This file does not write project rows, so the freeze trigger does not run.
-- Published and accepted estimates keep their rates in estimate_hour_rates,
-- written by the app while the estimate is still open. Rows already
-- published or accepted get no rates here, so they stay on the imported
-- estimating rates. A later link, delete, or unit-cost edit does not
-- rewrite those rows.
-- Deleting a labor line leaves the link id in place. The app treats a
-- missing or inactive line as no rate, and does not fall back.
-- 0156 is reserved. 0178 is unused. 0200 is profit basis. This is 0201.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists hour_labor_links (
  id serial primary key,
  shop_id text not null,
  hour_code text not null,
  tab_item_id int,
  updated_at timestamptz not null default now(),
  constraint hour_labor_links_shop_chk check (char_length(btrim(shop_id)) > 0),
  constraint hour_labor_links_code_chk check (
    hour_code in ('eng', 'eng_ot', 'shop', 'su_db', 'su_db_ot', 'sb', 'sb_ot', 'shop_wire')
  ),
  constraint hour_labor_links_shop_code_uq unique (shop_id, hour_code)
);

create index if not exists hour_labor_links_item_idx
  on hour_labor_links (tab_item_id)
  where tab_item_id is not null;

create table if not exists estimate_hour_rates (
  project_id int not null,
  hour_code text not null,
  rate double precision not null default 0,
  constraint estimate_hour_rates_pk primary key (project_id, hour_code),
  constraint estimate_hour_rates_code_chk check (
    hour_code in ('eng', 'eng_ot', 'shop', 'su_db', 'su_db_ot', 'sb', 'sb_ot', 'shop_wire')
  ),
  constraint estimate_hour_rates_rate_chk check (rate >= 0)
);
