-- Names for the Lists tabs (Labor, Equipment, and the rest).
-- The section stored on tab_items and on estimate lines stays the tab key.
-- A rename changes the label the shop sees. It does not move hour rates,
-- totals, or business tabs. Labor cannot be renamed or hidden: hour rates
-- read the Labor list by that key.
-- A hidden row is a built-in tab the shop removed after it had no items.
-- Custom tabs are rows the shop added. Material is not a list tab.
-- 0156 is reserved. 0178 is unused. 0206 is contract review signatures. This is 0207.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists list_tabs (
  shop_id text not null,
  tab_key text not null,
  label text not null,
  hidden boolean not null default false,
  custom boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (shop_id, tab_key),
  constraint list_tabs_shop_chk check (char_length(btrim(shop_id)) > 0),
  constraint list_tabs_key_len check (char_length(btrim(tab_key)) between 1 and 40),
  constraint list_tabs_label_len check (char_length(btrim(label)) between 1 and 40),
  constraint list_tabs_labor_chk check (
    tab_key <> 'Labor' or (hidden = false and label = 'Labor')
  )
);

create unique index if not exists list_tabs_shop_label_ci
  on list_tabs (shop_id, lower(btrim(label)))
  where hidden = false;
