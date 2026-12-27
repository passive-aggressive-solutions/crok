-- Project costs and Field costs on an estimate.
-- Two blocks per estimate. Use starts off and Spread starts off, so an
-- existing estimate adds $0. Rows are optional.
-- An hours row keeps the rate and category it was priced at once the
-- estimate is submitted or accepted. A draft leaves those null and prices
-- from the live Labor list, the same way hour rates resolve.
-- This file does not update project or section rows. New tables do not
-- fire the freeze trigger.
-- 0156 is reserved. 0178 is unused. 0209 is the misc allowance. This is 0210.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists estimate_cost_blocks (
  id bigserial primary key,
  project_id integer not null references projects (id) on delete cascade,
  kind text not null,
  enabled boolean not null default false,
  spread boolean not null default false,
  constraint estimate_cost_blocks_kind_chk check (kind in ('project', 'field')),
  constraint estimate_cost_blocks_project_kind unique (project_id, kind)
);

create table if not exists estimate_cost_rows (
  id bigserial primary key,
  block_id bigint not null references estimate_cost_blocks (id) on delete cascade,
  sort_order integer not null default 0,
  row_kind text not null,
  description text not null default '',
  hour_code text,
  tab_item_id integer,
  hours double precision not null default 0,
  category text,
  amount double precision not null default 0,
  multiplier double precision not null default 1,
  bm_pct double precision not null default 0,
  frozen_rate double precision,
  frozen_category text,
  constraint estimate_cost_rows_kind_chk check (row_kind in ('hours', 'fixed')),
  constraint estimate_cost_rows_desc_len check (char_length(description) <= 160),
  constraint estimate_cost_rows_hours_chk check (hours >= 0),
  constraint estimate_cost_rows_amount_chk check (amount >= 0),
  constraint estimate_cost_rows_multiplier_chk check (multiplier >= 0),
  constraint estimate_cost_rows_bm_chk check (bm_pct >= 0),
  constraint estimate_cost_rows_frozen_rate_chk check (frozen_rate is null or frozen_rate >= 0),
  constraint estimate_cost_rows_category_chk check (
    category is null or category in ('engineering', 'material', 'labor')
  ),
  constraint estimate_cost_rows_frozen_category_chk check (
    frozen_category is null or frozen_category in ('engineering', 'material', 'labor')
  ),
  constraint estimate_cost_rows_hour_code_chk check (
    hour_code is null or hour_code in (
      'eng', 'eng_ot', 'shop', 'su_db', 'su_db_ot', 'sb', 'sb_ot', 'shop_wire',
      'inhouse_mgmt', 'field_mgmt'
    )
  ),
  constraint estimate_cost_rows_shape_chk check (
    (
      row_kind = 'hours'
      and category is null
      and (
        (hour_code is not null and tab_item_id is null)
        or (hour_code is null and tab_item_id is not null)
      )
    )
    or (
      row_kind = 'fixed'
      and category is not null
      and hour_code is null
      and tab_item_id is null
    )
  )
);

create index if not exists estimate_cost_rows_block_idx
  on estimate_cost_rows (block_id, sort_order, id);
