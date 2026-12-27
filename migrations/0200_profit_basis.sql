-- Profit can stay one percentage, or labor can come from price-list hours.
-- A draft copies profit_pct into both margins and stays on the percentage
-- path, so the total matches until someone chooses otherwise.
-- labor_basis defaults to percent on every row, including a published or
-- accepted one. That default is not an update, so the freeze trigger does
-- not run.
-- Published and accepted rows are not updated. The freeze trigger rejects
-- any other change, which is what stopped this file on a shop database that
-- already had those rows. The new margin columns stay null there. Null means
-- the app keeps using profit_pct: viewing, printing, accepting, and a new
-- revision all stay on today's single rate. Copying the live rate into those
-- columns would price an older revision at the live rate, because print and
-- accept read profit_pct from the snapshot and use these columns when set.
-- print_prefs has no freeze trigger. Those rows are shop defaults and are seeded.
-- Overhead, tax, and the business multiplier are not rewritten here.
-- This file was corrected before any database recorded it. A database at
-- 0199 runs this version. 0156 is reserved. 0178 is unused. 0199 is the
-- section description. This is 0200.

alter table projects add column if not exists labor_basis text not null default 'percent';
alter table projects add column if not exists labor_profit_pct double precision;
alter table projects add column if not exists material_profit_pct double precision;

alter table projects drop constraint if exists projects_labor_basis_chk;
alter table projects add constraint projects_labor_basis_chk check (labor_basis in ('percent', 'hours'));

-- bid_state arrives in 0174. A database that has not applied it yet has no
-- published or accepted rows for this trigger, so every row is seeded.
do $profit_basis$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'projects'
       and column_name = 'bid_state'
  ) then
    update projects
       set labor_profit_pct = profit_pct
     where labor_profit_pct is null
       and bid_state is distinct from 'published'
       and bid_state is distinct from 'accepted';
    update projects
       set material_profit_pct = profit_pct
     where material_profit_pct is null
       and bid_state is distinct from 'published'
       and bid_state is distinct from 'accepted';
  else
    update projects
       set labor_profit_pct = profit_pct
     where labor_profit_pct is null;
    update projects
       set material_profit_pct = profit_pct
     where material_profit_pct is null;
  end if;
end
$profit_basis$;

alter table print_prefs add column if not exists labor_basis text not null default 'percent';
alter table print_prefs add column if not exists labor_profit_pct double precision;
alter table print_prefs add column if not exists material_profit_pct double precision;

alter table print_prefs drop constraint if exists print_prefs_labor_basis_chk;
alter table print_prefs add constraint print_prefs_labor_basis_chk check (labor_basis in ('percent', 'hours'));

update print_prefs
set labor_profit_pct = profit_pct
where labor_profit_pct is null;

update print_prefs
set material_profit_pct = profit_pct
where material_profit_pct is null;
