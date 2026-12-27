-- Inhouse management and Field management sit beside the eight hour types.
-- They are not EN, SH, SU/DB, or the other hour columns. Field hours stay on SU/DB.
-- A draft prices by the hour from the Lists link. A missing or broken link is $0.
-- The job chooses the sale method and the percentage. Section hours are used
-- only when that method is by the hour. Existing rows default to by the hour,
-- a zero percentage, and zero hours, so management adds $0.
-- This file does not update project or section rows. Adding a column with a
-- default is not an update, so the freeze trigger does not run.
-- Published and accepted estimates keep their rates in estimate_hour_rates.
-- No rows are written here.
-- 0156 is reserved. 0178 and 0187 are unused. 0202 is feedback files. This is 0203.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table hour_labor_links drop constraint if exists hour_labor_links_code_chk;
alter table hour_labor_links add constraint hour_labor_links_code_chk check (
  hour_code in (
    'eng', 'eng_ot', 'shop', 'su_db', 'su_db_ot', 'sb', 'sb_ot', 'shop_wire',
    'inhouse_mgmt', 'field_mgmt'
  )
);

alter table estimate_hour_rates drop constraint if exists estimate_hour_rates_code_chk;
alter table estimate_hour_rates add constraint estimate_hour_rates_code_chk check (
  hour_code in (
    'eng', 'eng_ot', 'shop', 'su_db', 'su_db_ot', 'sb', 'sb_ot', 'shop_wire',
    'inhouse_mgmt', 'field_mgmt'
  )
);

alter table projects add column if not exists inhouse_method text not null default 'hour';
alter table projects add column if not exists inhouse_pct double precision not null default 0;
alter table projects add column if not exists field_method text not null default 'hour';
alter table projects add column if not exists field_pct double precision not null default 0;

alter table projects drop constraint if exists projects_inhouse_method_chk;
alter table projects add constraint projects_inhouse_method_chk
  check (inhouse_method in ('hour', 'material', 'labor', 'both'));
alter table projects drop constraint if exists projects_field_method_chk;
alter table projects add constraint projects_field_method_chk
  check (field_method in ('hour', 'material', 'labor', 'both'));
alter table projects drop constraint if exists projects_inhouse_pct_chk;
alter table projects add constraint projects_inhouse_pct_chk check (inhouse_pct >= 0);
alter table projects drop constraint if exists projects_field_pct_chk;
alter table projects add constraint projects_field_pct_chk check (field_pct >= 0);

-- 0174 creates estimate_sections. A check that applies later files first
-- must not fail when that table is not there yet. Normal order adds the columns.
do $mgmt_sections$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  execute 'alter table estimate_sections add column if not exists inhouse_hours double precision not null default 0';
  execute 'alter table estimate_sections add column if not exists field_hours double precision not null default 0';
  execute 'alter table estimate_sections drop constraint if exists estimate_sections_inhouse_hours_chk';
  execute 'alter table estimate_sections add constraint estimate_sections_inhouse_hours_chk check (inhouse_hours >= 0)';
  execute 'alter table estimate_sections drop constraint if exists estimate_sections_field_hours_chk';
  execute 'alter table estimate_sections add constraint estimate_sections_field_hours_chk check (field_hours >= 0)';
end
$mgmt_sections$;
