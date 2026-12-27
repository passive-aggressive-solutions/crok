-- 0097. 0096 belongs to the open authenticator-session change.
--
-- Fill estimating defaults on sample and demo shops only, and only where a
-- value is missing or still the built-in placeholder. A value a person saved
-- is left alone. Nothing is deleted.
--
-- Sample and demo shops are the same ids isSampleOrDemoShop uses:
-- sample-owner, sample-lexington, and demo-shop-owner.
--
-- Labor rates still at the placeholder $85, matched on the item name.
-- Travel and per diem stay at $85. Operator stays at $85. A name that matches
-- none of these stays at $85. The first match wins:
--   Project Manager 115
--   Superintendent 105
--   Programmer or PLC 110
--   Drafter or CAD 75
--   Estimator 95
--   Engineer 125
--   Foreman 90
--   Journeyman 80
--   Electrician, Plumber, Welder, or Fitter 80
--   Apprentice 50
--   Helper or Laborer 42
--
-- Staff access is inserted only for people whose email ends in @sample.invalid,
-- and only on these shops. A real account seated in the sample shop is not
-- changed. An access row that already exists is not changed.
--
-- Existing estimates are not touched. Shop terms and print settings stay on
-- the shop. A later migration can still fill an old estimate from the person
-- who wrote it, and it will not pick up this shop document.

drop table if exists _crok_0097_shops;
create temp table _crok_0097_shops (shop_id text primary key);

insert into _crok_0097_shops (shop_id)
select v.shop_id
from (values ('sample-owner'), ('sample-lexington'), ('demo-shop-owner')) as v(shop_id)
where exists (select 1 from employees e where e.shop_id = v.shop_id)
   or exists (select 1 from projects p where p.user_id = v.shop_id)
   or exists (select 1 from tab_items t where t.user_id = v.shop_id);

-- Terms. One short sample document, and only when the shop has none.
insert into terms_docs (user_id, title, body, is_default)
select h.shop_id,
       'Standard Terms (sample)',
       $body$Sample text. Replace this with your company's own terms before you send a proposal.

1. Scope. The work is only what this proposal quotes. Anything that is not listed is not included.

2. Changes. A change to the scope, the price, or the schedule is made only by a written change order that both sides sign before the extra work starts.

3. Payment. Progress bills are issued as the work proceeds. Each bill is due net 30 days from the invoice date.

4. How long this proposal lasts. This proposal is valid for 30 days from its date. After that it expires unless it is confirmed in writing.

5. Exclusions. Permits and bonds are excluded unless this proposal lists them. Concealed conditions, and work that cannot be seen until something is opened up, are excluded and priced separately.

6. Warranty. Workmanship is warranted for one year from the date the work is substantially complete. This does not cover material the owner supplies, ordinary wear, or damage by others.$body$,
       true
from _crok_0097_shops h
where not exists (select 1 from terms_docs t where t.user_id = h.shop_id);

-- Print settings. Created on first use by the app, so make the table here too.
create table if not exists print_prefs (
  user_id text primary key,
  overhead_pct double precision not null default 0.10,
  profit_pct double precision not null default 0.15,
  tax_pct double precision not null default 0.0825,
  tax_exempt boolean not null default false,
  print_show_parts boolean not null default true,
  print_show_notes boolean not null default true,
  print_show_sigs boolean not null default true,
  print_valid_days int not null default 30,
  terms_id int,
  print_logo_id int
);
alter table print_prefs add column if not exists business_pct double precision not null default 0;
alter table print_prefs add column if not exists business_tabs text not null default '[]';
alter table print_prefs add column if not exists updated_at timestamptz;

insert into print_prefs (
  user_id, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, updated_at
)
select h.shop_id,
       0.10,
       0.15,
       0.0825,
       30,
       (
         select t.id
         from terms_docs t
         where t.user_id = h.shop_id
           and t.title = 'Standard Terms (sample)'
         order by t.id
         limit 1
       ),
       now()
from _crok_0097_shops h
where not exists (select 1 from print_prefs p where p.user_id = h.shop_id);

-- A saved terms choice stays. A blank one points at the sample document.
update print_prefs p
set terms_id = t.id
from terms_docs t
where t.user_id = p.user_id
  and t.title = 'Standard Terms (sample)'
  and p.user_id in (select shop_id from _crok_0097_shops)
  and p.terms_id is null
  and t.id = (
    select min(x.id) from terms_docs x
    where x.user_id = p.user_id and x.title = 'Standard Terms (sample)'
  );

-- Letterhead. Only when the shop already has a logo and none is chosen.
do $$
begin
  if to_regclass('public.print_logos') is null then
    return;
  end if;
  update print_prefs p
     set print_logo_id = picked.id
    from (
      select distinct on (user_id) user_id, id
      from print_logos
      where user_id in (select shop_id from _crok_0097_shops)
      order by user_id, is_default desc, id
    ) picked
   where p.user_id = picked.user_id
     and p.print_logo_id is null;
end $$;

-- Placeholder labor rates. A rate that is not $85 is a saved rate.
update tab_items t
set unit_cost = matched.rate
from (
  select id,
         case
           when name ~* '(^|[^[:alpha:]])travel([^[:alpha:]]|$)'
             or name ~* '(^|[^[:alpha:]])per[[:space:]_-]*diem([^[:alpha:]]|$)' then null
           when name ~* '(^|[^[:alpha:]])project[[:space:]_-]*manager([^[:alpha:]]|$)' then 115
           when name ~* '(^|[^[:alpha:]])superintendent([^[:alpha:]]|$)' then 105
           when name ~* '(^|[^[:alpha:]])programmer([^[:alpha:]]|$)'
             or name ~* '(^|[^[:alpha:]])plc([^[:alpha:]]|$)' then 110
           when name ~* '(^|[^[:alpha:]])drafter([^[:alpha:]]|$)'
             or name ~* '(^|[^[:alpha:]])cad([^[:alpha:]]|$)' then 75
           when name ~* '(^|[^[:alpha:]])estimator([^[:alpha:]]|$)' then 95
           when name ~* '(^|[^[:alpha:]])engineer([^[:alpha:]]|$)' then 125
           when name ~* '(^|[^[:alpha:]])foreman([^[:alpha:]]|$)' then 90
           when name ~* '(^|[^[:alpha:]])journeyman([^[:alpha:]]|$)' then 80
           when name ~* '(^|[^[:alpha:]])electrician([^[:alpha:]]|$)'
             or name ~* '(^|[^[:alpha:]])plumber([^[:alpha:]]|$)'
             or name ~* '(^|[^[:alpha:]])welder([^[:alpha:]]|$)'
             or name ~* 'fitter' then 80
           when name ~* '(^|[^[:alpha:]])apprentice([^[:alpha:]]|$)' then 50
           when name ~* '(^|[^[:alpha:]])helper([^[:alpha:]]|$)'
             or name ~* '(^|[^[:alpha:]])laborer([^[:alpha:]]|$)' then 42
           else null
         end as rate
  from tab_items
  where user_id in (select shop_id from _crok_0097_shops)
    and unit_cost = 85
) matched
where t.id = matched.id
  and matched.rate is not null
  and matched.rate <> t.unit_cost;

-- Company name. The company record is one row, id 1. Fill a blank name from
-- the sample shop's display name (the careers site name). A saved name stays.
create table if not exists company (
  id int primary key default 1,
  name text not null default '',
  shop_id text not null default ''
);

do $$
declare
  display text;
begin
  if to_regclass('public.recruit_careers_site') is null then
    return;
  end if;
  if not exists (select 1 from _crok_0097_shops) then
    return;
  end if;
  select btrim(s.company_name) into display
  from recruit_careers_site s
  join _crok_0097_shops h on h.shop_id = s.shop_id
  where btrim(coalesce(s.company_name, '')) <> ''
  order by case s.shop_id
    when 'sample-owner' then 0
    when 'demo-shop-owner' then 1
    when 'sample-lexington' then 2
    else 3
  end
  limit 1;
  if display is null or display = '' then
    return;
  end if;
  insert into company (id, name)
  select 1, display
  where not exists (select 1 from company where id = 1);
  update company
     set name = display
   where id = 1
     and btrim(coalesce(name, '')) = '';
end $$;

-- Estimate sign-off. Add the shop row when it is missing, with sign-off on
-- and the built-in bands. Copy the other switches from the company row so
-- timesheets and receipts stay as they are. An existing shop row is not changed.
insert into approval_settings (
  shop_id, enabled, timesheets, receipts, estimates, estimate_bands, updated_by
)
select h.shop_id,
       coalesce(d.enabled, true),
       coalesce(d.timesheets, true),
       coalesce(d.receipts, true),
       true,
       '[{"from":25000,"roles":["project_manager","chief_estimator"],"people":[]},{"from":100000,"roles":["owner","admin"],"people":[]}]'::jsonb,
       'migration 0097'
from _crok_0097_shops h
left join approval_settings d on d.shop_id = '*'
where not exists (select 1 from approval_settings a where a.shop_id = h.shop_id);

-- Role defaults from access.ts for @sample.invalid people only.
-- Missing rows are inserted. An existing row is not updated and not deleted.
insert into employee_access (employee_id, module_id, access)
select e.id, v.module_id, v.access
from employees e
join _crok_0097_shops h on h.shop_id = e.shop_id
join (
  values
    ('owner', 'me', 'admin'),
    ('owner', 'estimate', 'admin'),
    ('owner', 'job', 'admin'),
    ('owner', 'time', 'admin'),
    ('owner', 'recruit', 'admin'),
    ('owner', 'account', 'admin'),
    ('owner', 'report', 'admin'),
    ('owner', 'expense', 'admin'),
    ('owner', 'material', 'admin'),
    ('owner', 'manufacture', 'admin'),
    ('owner', 'storage', 'admin'),
    ('owner', 'apps', 'admin'),
    ('owner', 'chat', 'admin'),
    ('owner', 'mail', 'admin'),
    ('owner', 'crm', 'admin'),
    ('owner', 'crok', 'admin'),
    ('developer', 'me', 'admin'),
    ('developer', 'estimate', 'admin'),
    ('developer', 'job', 'admin'),
    ('developer', 'time', 'admin'),
    ('developer', 'recruit', 'admin'),
    ('developer', 'account', 'admin'),
    ('developer', 'report', 'admin'),
    ('developer', 'expense', 'admin'),
    ('developer', 'material', 'admin'),
    ('developer', 'manufacture', 'admin'),
    ('developer', 'storage', 'admin'),
    ('developer', 'apps', 'admin'),
    ('developer', 'chat', 'admin'),
    ('developer', 'mail', 'admin'),
    ('developer', 'crm', 'admin'),
    ('developer', 'crok', 'admin'),
    ('admin', 'estimate', 'edit'),
    ('admin', 'job', 'edit'),
    ('admin', 'time', 'edit'),
    ('admin', 'recruit', 'edit'),
    ('admin', 'account', 'edit'),
    ('admin', 'report', 'edit'),
    ('admin', 'expense', 'edit'),
    ('admin', 'material', 'edit'),
    ('admin', 'manufacture', 'edit'),
    ('admin', 'storage', 'edit'),
    ('admin', 'chat', 'edit'),
    ('admin', 'mail', 'edit'),
    ('admin', 'crok', 'none'),
    ('it_admin', 'estimate', 'view'),
    ('it_admin', 'job', 'view'),
    ('it_admin', 'time', 'view'),
    ('it_admin', 'recruit', 'none'),
    ('it_admin', 'account', 'none'),
    ('it_admin', 'report', 'view'),
    ('it_admin', 'expense', 'none'),
    ('it_admin', 'material', 'view'),
    ('it_admin', 'manufacture', 'none'),
    ('it_admin', 'storage', 'view'),
    ('it_admin', 'chat', 'view'),
    ('it_admin', 'mail', 'none'),
    ('it_admin', 'crok', 'none'),
    ('it', 'estimate', 'view'),
    ('it', 'job', 'none'),
    ('it', 'time', 'none'),
    ('it', 'recruit', 'none'),
    ('it', 'account', 'none'),
    ('it', 'report', 'view'),
    ('it', 'expense', 'none'),
    ('it', 'material', 'none'),
    ('it', 'manufacture', 'none'),
    ('it', 'storage', 'none'),
    ('it', 'chat', 'view'),
    ('it', 'mail', 'none'),
    ('it', 'crok', 'none'),
    ('chief_estimator', 'estimate', 'admin'),
    ('chief_estimator', 'job', 'edit'),
    ('chief_estimator', 'time', 'edit'),
    ('chief_estimator', 'recruit', 'none'),
    ('chief_estimator', 'account', 'none'),
    ('chief_estimator', 'report', 'view'),
    ('chief_estimator', 'expense', 'none'),
    ('chief_estimator', 'material', 'admin'),
    ('chief_estimator', 'manufacture', 'edit'),
    ('chief_estimator', 'storage', 'view'),
    ('chief_estimator', 'chat', 'edit'),
    ('chief_estimator', 'mail', 'none'),
    ('chief_estimator', 'crok', 'none'),
    ('estimator', 'estimate', 'edit'),
    ('estimator', 'job', 'view'),
    ('estimator', 'time', 'edit'),
    ('estimator', 'recruit', 'none'),
    ('estimator', 'account', 'none'),
    ('estimator', 'report', 'view'),
    ('estimator', 'expense', 'none'),
    ('estimator', 'material', 'view'),
    ('estimator', 'manufacture', 'edit'),
    ('estimator', 'storage', 'view'),
    ('estimator', 'chat', 'edit'),
    ('estimator', 'mail', 'none'),
    ('estimator', 'crok', 'none'),
    ('viewer', 'estimate', 'view'),
    ('viewer', 'job', 'view'),
    ('viewer', 'time', 'edit'),
    ('viewer', 'recruit', 'none'),
    ('viewer', 'account', 'none'),
    ('viewer', 'report', 'view'),
    ('viewer', 'expense', 'none'),
    ('viewer', 'material', 'none'),
    ('viewer', 'manufacture', 'none'),
    ('viewer', 'storage', 'none'),
    ('viewer', 'chat', 'edit'),
    ('viewer', 'mail', 'none'),
    ('viewer', 'crok', 'none'),
    ('project_manager', 'estimate', 'edit'),
    ('project_manager', 'job', 'admin'),
    ('project_manager', 'time', 'edit'),
    ('project_manager', 'recruit', 'none'),
    ('project_manager', 'account', 'none'),
    ('project_manager', 'report', 'view'),
    ('project_manager', 'expense', 'edit'),
    ('project_manager', 'material', 'none'),
    ('project_manager', 'manufacture', 'none'),
    ('project_manager', 'storage', 'edit'),
    ('project_manager', 'chat', 'edit'),
    ('project_manager', 'mail', 'none'),
    ('project_manager', 'crok', 'none')
) as v(role, module_id, access)
  on v.role = case
    when regexp_replace(lower(btrim(coalesce(e.role, ''))), '[[:space:]-]+', '_', 'g') ~ '^project_?manager'
      then 'project_manager'
    else regexp_replace(lower(btrim(coalesce(e.role, ''))), '[[:space:]-]+', '_', 'g')
  end
where (
    lower(btrim(coalesce(e.email, ''))) like '%@sample.invalid'
    or exists (
      select 1 from "user" u
      where u.id = e.user_id
        and lower(btrim(coalesce(u.email, ''))) like '%@sample.invalid'
    )
  )
  and not exists (
    select 1 from employee_access a
    where a.employee_id = e.id and a.module_id = v.module_id
  );

drop table if exists _crok_0097_shops;
