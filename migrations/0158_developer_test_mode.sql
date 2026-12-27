-- Developer Test Mode. Owner and admin assign shop users as developers.
-- Missing master row means on (the app default). This file does not turn it off.
-- The software owner is seeded with Testing on only when that
-- account is already on a shop. A later owner change is not overwritten:
-- the insert does nothing if the row is already there. If the account is
-- not here yet, Shop desk settings > Developer test adds them in one click.

create table if not exists developer_test_mode (
  shop_id text primary key,
  enabled boolean not null default true,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists developer_testers (
  shop_id text not null,
  user_id text not null,
  testing boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);

do $dev_test$
begin
  if to_regclass('public.employees') is null then
    return;
  end if;
  if to_regclass('public."user"') is not null then
    insert into developer_testers (shop_id, user_id, testing, created_by, updated_by)
    select e.shop_id, e.user_id, true, 'migration-0158', 'migration-0158'
      from employees e
      left join "user" u on u.id = e.user_id
     where coalesce(btrim(e.user_id), '') <> ''
       and coalesce(btrim(e.shop_id), '') <> ''
       and (
         lower(btrim(coalesce(u.email, ''))) = 'owner-not-configured'
         or lower(btrim(coalesce(e.email, ''))) = 'owner-not-configured'
       )
    on conflict (shop_id, user_id) do nothing;
  else
    insert into developer_testers (shop_id, user_id, testing, created_by, updated_by)
    select e.shop_id, e.user_id, true, 'migration-0158', 'migration-0158'
      from employees e
     where lower(btrim(coalesce(e.email, ''))) = 'owner-not-configured'
       and coalesce(btrim(e.shop_id), '') <> ''
       and coalesce(btrim(e.user_id), '') <> ''
    on conflict (shop_id, user_id) do nothing;
  end if;
  insert into developer_test_mode (shop_id, enabled, updated_by)
  select distinct shop_id, true, 'migration-0158'
    from developer_testers
  on conflict (shop_id) do nothing;
end
$dev_test$;
