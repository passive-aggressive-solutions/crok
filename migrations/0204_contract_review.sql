-- Contract review settings. Ranks and dollar tiers an owner or admin can edit.
-- Estimate accept still uses approval_settings.estimate_bands. This file does
-- not write estimate_signoffs and does not insert shop roles.
-- Rank is filled only where it is still null, matched on the existing slug or
-- label. Viewer, IT, IT Admin, and Developer stay unranked.
-- 0156 is reserved. 0178 is unused. 0203 is management markups. This is 0204.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table shop_roles add column if not exists rank integer;
alter table shop_roles drop constraint if exists shop_roles_rank_chk;
alter table shop_roles add constraint shop_roles_rank_chk
  check (rank is null or (rank >= 0 and rank <= 1000));

update shop_roles as r
set rank = picked.rank
from (
  select shop_id, slug,
         case
           when slug_key in ('owner', 'admin') or label_key in ('owner', 'admin') then 100
           when slug_key = 'president' or label_key = 'president' then 80
           when slug_key in ('business_manager', 'director_of_operations', 'dir_of_operations')
             or label_key in ('business_manager', 'director_of_operations', 'dir_of_operations') then 60
           when slug_key in ('chief_estimator', 'engineering_supervisor', 'branch_manager')
             or label_key in ('chief_estimator', 'engineering_supervisor', 'branch_manager') then 40
           when slug_key = 'estimator' or label_key = 'estimator' then 20
           else null
         end as rank
  from (
    select shop_id, slug,
           lower(regexp_replace(btrim(coalesce(slug, '')), '[\s.\-]+', '_', 'g')) as slug_key,
           lower(regexp_replace(btrim(coalesce(label, '')), '[\s.\-]+', '_', 'g')) as label_key
    from shop_roles
    where rank is null
  ) keyed
) picked
where r.shop_id = picked.shop_id
  and r.slug = picked.slug
  and r.rank is null
  and picked.rank is not null;

create table if not exists contract_review_settings (
  shop_id text primary key,
  required boolean not null default true,
  folder_name text not null default 'Contract Review Form',
  external_label text not null default 'Parent company management approval required',
  manual_label text not null default 'Forms',
  document_label text not null default 'Contract Form',
  approved_by text not null default '',
  revision_on date,
  print_logo_id int,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint contract_review_settings_folder_len check (char_length(folder_name) between 1 and 80),
  constraint contract_review_settings_external_len check (char_length(external_label) between 1 and 200),
  constraint contract_review_settings_manual_len check (char_length(manual_label) between 1 and 80),
  constraint contract_review_settings_document_len check (char_length(document_label) between 1 and 80),
  constraint contract_review_settings_approved_len check (char_length(approved_by) <= 120)
);

create table if not exists contract_review_tiers (
  id serial primary key,
  shop_id text not null,
  sort_order int not null,
  ceiling double precision,
  inclusive boolean not null default false,
  sig1_roles jsonb not null default '[]'::jsonb,
  sig2_roles jsonb not null default '[]'::jsonb,
  external boolean not null default false,
  unique (shop_id, sort_order),
  constraint contract_review_tiers_order_chk check (sort_order >= 1 and sort_order <= 10),
  constraint contract_review_tiers_ceiling_chk check (ceiling is null or ceiling > 0),
  constraint contract_review_tiers_roles_chk check (
    jsonb_typeof(sig1_roles) = 'array' and jsonb_typeof(sig2_roles) = 'array'
  )
);

create unique index if not exists contract_review_tiers_open_uidx
  on contract_review_tiers (shop_id)
  where ceiling is null;

-- One settings row and six tiers per shop that already has people, roles, or
-- approval settings, plus the company default. A shop that turned estimate
-- sign-off off keeps contract review off. A second run does not put rows back
-- and does not change a rank, a tier, or the required flag already saved.
do $seed$
begin
  create temp table _crok_0204_shops (shop_id text primary key) on commit drop;
  insert into _crok_0204_shops (shop_id) values ('*') on conflict do nothing;

  if to_regclass('public.approval_settings') is not null then
    insert into _crok_0204_shops (shop_id)
    select distinct btrim(shop_id) from approval_settings
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;
  if to_regclass('public.shop_roles') is not null then
    insert into _crok_0204_shops (shop_id)
    select distinct btrim(shop_id) from shop_roles
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;
  if to_regclass('public.employees') is not null then
    insert into _crok_0204_shops (shop_id)
    select distinct btrim(shop_id) from employees
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;

  if to_regclass('public.approval_settings') is not null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'approval_settings' and column_name = 'estimates'
     ) then
    insert into contract_review_settings (shop_id, required)
    select s.shop_id, coalesce(a.estimates, true)
      from _crok_0204_shops s
      left join approval_settings a on a.shop_id = s.shop_id
    on conflict (shop_id) do nothing;
  else
    insert into contract_review_settings (shop_id)
    select shop_id from _crok_0204_shops
    on conflict (shop_id) do nothing;
  end if;

  insert into contract_review_tiers (shop_id, sort_order, ceiling, inclusive, sig1_roles, sig2_roles, external)
  select s.shop_id, v.sort_order, v.ceiling, v.inclusive, v.sig1::jsonb, v.sig2::jsonb, v.external
    from contract_review_settings s
    cross join (values
      (1, 50000::double precision, false, '[]', '[]', false),
      (2, 250000::double precision, false,
        '["chief_estimator","engineering_supervisor","branch_manager"]', '[]', false),
      (3, 1000000::double precision, true,
        '["chief_estimator","engineering_supervisor","branch_manager"]',
        '["business_manager","chief_estimator","director_of_operations"]', false),
      (4, 2000000::double precision, true,
        '["business_manager","chief_estimator","director_of_operations"]',
        '["president"]', false),
      (5, 4500000::double precision, true, '["president"]', '[]', false),
      (6, null::double precision, false, '[]', '[]', true)
    ) as v(sort_order, ceiling, inclusive, sig1, sig2, external)
   where not exists (
     select 1 from contract_review_tiers t where t.shop_id = s.shop_id
   );
end
$seed$;
