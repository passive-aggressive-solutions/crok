-- Auto hours on a Project costs or Field costs hours row.
-- Manual keeps the typed hours. Auto is a percent of section labor hours.
-- The basis is line items only. Cost-block rows are not in that sum.
-- Field PM defaults to SU/DB + SU/DB OT. There is no SU/DB Sunday OT column.
-- In-house PM defaults to ENG + ENG OT. Sunday ENG OT is not included.
-- Company defaults are Added PM Inhouse 10% and Added PM Field 15%.
-- A draft that still follows the company reads those percents live.
-- Freeze writes the hours, the percent, and the basis quantity. A
-- published, accepted, won, or job copy keeps that snapshot.
-- 0156 is reserved. 0178 is unused. 0214 is assembly block misc. This is 0215.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table estimate_cost_rows
  add column if not exists hours_mode text not null default 'manual',
  add column if not exists hours_pct double precision,
  add column if not exists hours_basis text,
  add column if not exists hours_pct_follows boolean not null default true,
  add column if not exists hours_basis_qty double precision,
  add column if not exists hours_frozen boolean not null default false;

alter table estimate_cost_rows drop constraint if exists estimate_cost_rows_hours_mode_chk;
alter table estimate_cost_rows add constraint estimate_cost_rows_hours_mode_chk check (
  hours_mode in ('manual', 'auto')
  and (row_kind = 'hours' or hours_mode = 'manual')
);

alter table estimate_cost_rows drop constraint if exists estimate_cost_rows_hours_pct_chk;
alter table estimate_cost_rows add constraint estimate_cost_rows_hours_pct_chk check (
  hours_pct is null or (hours_pct >= 0 and hours_pct <= 1)
);

alter table estimate_cost_rows drop constraint if exists estimate_cost_rows_hours_basis_chk;
alter table estimate_cost_rows add constraint estimate_cost_rows_hours_basis_chk check (
  hours_basis is null or hours_basis in (
    'su_db_family', 'eng_family', 'shop', 'standby', 'all_labor'
  )
);

create table if not exists shop_pm_hour_defaults (
  shop_id text primary key,
  inhouse_pct double precision not null default 0.10,
  field_pct double precision not null default 0.15,
  updated_at timestamptz not null default now(),
  constraint shop_pm_hour_defaults_shop_chk check (char_length(btrim(shop_id)) > 0),
  constraint shop_pm_hour_defaults_inhouse_chk check (inhouse_pct >= 0 and inhouse_pct <= 1),
  constraint shop_pm_hour_defaults_field_chk check (field_pct >= 0 and field_pct <= 1)
);

create table if not exists cost_hours_audit (
  id bigserial primary key,
  shop_id text not null,
  actor_id text not null,
  project_id integer,
  row_id bigint,
  field text not null,
  old_value text,
  new_value text not null,
  created_at timestamptz not null default now(),
  constraint cost_hours_audit_shop_chk check (char_length(btrim(shop_id)) > 0),
  constraint cost_hours_audit_field_chk check (
    field in ('mode', 'pct', 'basis', 'company_inhouse', 'company_field')
  )
);

create index if not exists cost_hours_audit_shop_idx
  on cost_hours_audit (shop_id, created_at, id);
