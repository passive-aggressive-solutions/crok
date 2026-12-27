-- Per-module data scope. No row means the module sees its own company and every location.
-- A share lets another company read parts or part lists. It does not let them write.
-- jobs and estimates are allowed data kinds so a later change can share them.
-- This file does not copy parts, lists, or estimates.
--
-- 0267 is the shop wipe. 0156 is reserved. 0178 is unused. This file is 0268.
-- Applied once, in basename order, by scripts/migrate.mjs.
-- Down path: migrations/down/0268_module_scope.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists module_scope (
  shop_id text not null,
  module_id text not null,
  limit_locations boolean not null default false,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  primary key (shop_id, module_id),
  constraint module_scope_shop_len check (char_length(btrim(shop_id)) between 1 and 40),
  constraint module_scope_module_len check (char_length(btrim(module_id)) between 1 and 40)
);

create table if not exists module_scope_location (
  shop_id text not null,
  module_id text not null,
  location_id int not null,
  primary key (shop_id, module_id, location_id),
  constraint module_scope_location_id_pos check (location_id > 0)
);

create table if not exists module_scope_share (
  shop_id text not null,
  module_id text not null,
  data_kind text not null,
  target_shop_id text not null,
  target_module_id text not null,
  target_location_id int not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, module_id, data_kind, target_shop_id, target_module_id, target_location_id),
  constraint module_scope_share_kind check (data_kind in ('parts', 'part_lists', 'jobs', 'estimates')),
  constraint module_scope_share_other_shop check (btrim(target_shop_id) <> btrim(shop_id)),
  constraint module_scope_share_target_len check (
    char_length(btrim(target_shop_id)) between 1 and 40
    and char_length(btrim(target_module_id)) between 1 and 40
  ),
  constraint module_scope_share_location_pos check (target_location_id > 0)
);

create index if not exists module_scope_share_target_idx
  on module_scope_share (target_shop_id, data_kind);

create table if not exists module_scope_audit (
  id bigserial primary key,
  shop_id text not null,
  module_id text not null,
  actor_id text not null,
  before_json jsonb not null,
  after_json jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists module_scope_audit_shop_idx
  on module_scope_audit (shop_id, module_id, id);

create or replace function module_scope_audit_freeze() returns trigger
language plpgsql as $freeze$
begin
  raise exception 'module_scope_audit is append-only';
end
$freeze$;

drop trigger if exists module_scope_audit_freeze on module_scope_audit;
create trigger module_scope_audit_freeze
  before update or delete on module_scope_audit
  for each row execute function module_scope_audit_freeze();

alter table parts add column if not exists office_id int;

create table if not exists part_office_backfill_report (
  id bigserial primary key,
  part_id int not null,
  shop_id text not null,
  office_id int not null,
  reason text not null,
  created_at timestamptz not null default now(),
  constraint part_office_backfill_report_reason_chk check (reason in ('no_main_office'))
);

-- Every part belongs to one office of its company.
-- The main office is used when one is flagged. Otherwise the lowest id is used
-- and listed here. A company that has parts and no offices stops the migration.
do $part_office_backfill$
declare
  missing text;
begin
  if to_regclass('public.parts') is null then
    return;
  end if;
  if to_regclass('public.office_locations') is null then
    if exists (select 1 from parts) then
      raise exception 'A company with parts has no office.';
    end if;
    return;
  end if;

  create temp table _crok_0268_part_shop on commit drop as
  select p.id,
         coalesce(nullif(btrim(p.shop_id), ''), nullif(btrim(p.user_id), '')) as shop_id
    from parts p
   where p.office_id is null;

  select string_agg(distinct coalesce(shop_id, '(blank)'), ', ' order by coalesce(shop_id, '(blank)'))
    into missing
    from _crok_0268_part_shop n
   where n.shop_id is null
      or not exists (
        select 1 from office_locations o where o.shop_id = n.shop_id
      );
  if missing is not null then
    raise exception 'A company with parts has no office: %', missing;
  end if;

  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'office_locations' and column_name = 'is_main'
  ) then
    update parts p
       set office_id = m.id
      from (
        select distinct on (shop_id) shop_id, id
          from office_locations
         where is_main
         order by shop_id, id
      ) m
      join _crok_0268_part_shop n on n.shop_id = m.shop_id
     where p.id = n.id
       and p.office_id is null;
  end if;

  insert into part_office_backfill_report (part_id, shop_id, office_id, reason)
  select p.id, n.shop_id, o.id, 'no_main_office'
    from parts p
    join _crok_0268_part_shop n on n.id = p.id
    join lateral (
      select id from office_locations
       where shop_id = n.shop_id
       order by id
       limit 1
    ) o on true
   where p.office_id is null;

  update parts p
     set office_id = r.office_id
    from part_office_backfill_report r
   where p.id = r.part_id
     and p.office_id is null;

  if exists (select 1 from parts where office_id is null) then
    raise exception 'A company with parts has no office.';
  end if;
end
$part_office_backfill$;

alter table parts alter column office_id set not null;

do $parts_office_fk$
begin
  if to_regclass('public.office_locations') is not null
     and not exists (select 1 from pg_constraint where conname = 'parts_office_fk') then
    alter table parts
      add constraint parts_office_fk
      foreign key (office_id) references office_locations (id) on delete restrict;
  end if;
  if to_regclass('public.office_locations') is not null
     and not exists (select 1 from pg_constraint where conname = 'module_scope_share_location_fk') then
    alter table module_scope_share
      add constraint module_scope_share_location_fk
      foreign key (target_location_id) references office_locations (id) on delete restrict;
  end if;
end
$parts_office_fk$;

create index if not exists parts_office_idx on parts (office_id);

-- A statement that omits the office uses the main office, then the lowest id.
-- The application sets a person's home office before insert.
create or replace function parts_require_office() returns trigger
language plpgsql as $parts_office$
declare
  shop text;
  office int;
  office_shop text;
begin
  shop := coalesce(nullif(btrim(new.shop_id), ''), nullif(btrim(new.user_id), ''));
  if new.office_id is not null then
    select shop_id into office_shop from office_locations where id = new.office_id;
    if office_shop is null then
      raise exception 'A part needs an office.';
    end if;
    if shop is not null and office_shop is distinct from shop then
      raise exception 'That office is not in this company.';
    end if;
    return new;
  end if;
  if shop is not null then
    select id into office
      from office_locations
     where shop_id = shop
     order by is_main desc, id
     limit 1;
  end if;
  if office is null and shop is not null then
    insert into office_locations (shop_id, name, is_main)
    values (shop, 'Main office', true)
    returning id into office;
  end if;
  if office is null then
    raise exception 'A part needs an office.';
  end if;
  new.office_id := office;
  return new;
end
$parts_office$;

drop trigger if exists parts_require_office on parts;
create trigger parts_require_office
  before insert or update of office_id on parts
  for each row execute function parts_require_office();

-- Shop wall. A read without crok.shop_id matches nothing, except a share aimed at that shop.
alter table module_scope enable row level security;
alter table module_scope force row level security;
drop policy if exists module_scope_shop on module_scope;
create policy module_scope_shop on module_scope
  using (
    shop_id = current_setting('crok.shop_id', true)
    or exists (
      select 1 from module_scope_share s
      where s.shop_id = module_scope.shop_id
        and s.module_id = module_scope.module_id
        and s.target_shop_id = current_setting('crok.shop_id', true)
    )
  )
  with check (shop_id = current_setting('crok.shop_id', true));

alter table module_scope_location enable row level security;
alter table module_scope_location force row level security;
drop policy if exists module_scope_location_shop on module_scope_location;
create policy module_scope_location_shop on module_scope_location
  using (
    shop_id = current_setting('crok.shop_id', true)
    or exists (
      select 1 from module_scope_share s
      where s.shop_id = module_scope_location.shop_id
        and s.module_id = module_scope_location.module_id
        and s.target_shop_id = current_setting('crok.shop_id', true)
    )
  )
  with check (shop_id = current_setting('crok.shop_id', true));

alter table module_scope_share enable row level security;
alter table module_scope_share force row level security;
drop policy if exists module_scope_share_shop on module_scope_share;
create policy module_scope_share_shop on module_scope_share
  using (
    shop_id = current_setting('crok.shop_id', true)
    or target_shop_id = current_setting('crok.shop_id', true)
  )
  with check (shop_id = current_setting('crok.shop_id', true));

alter table module_scope_audit enable row level security;
alter table module_scope_audit force row level security;
drop policy if exists module_scope_audit_shop on module_scope_audit;
create policy module_scope_audit_shop on module_scope_audit
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

comment on table module_scope is
  'One row when an owner has set a module scope. No row keeps the whole home company.';
comment on table module_scope_share is
  'Read-only grant of a data kind to one module at one office in another company.';
comment on column module_scope_share.data_kind is
  'parts and part_lists are wired. jobs and estimates are reserved.';
comment on column module_scope_share.target_module_id is
  'Receiving module. A share does not cover the rest of that company.';
comment on column module_scope_share.target_location_id is
  'Receiving office. Other offices of that module do not see the share.';
comment on column parts.office_id is
  'Office this part belongs to. Required. A module scoped to offices sees only these rows.';
comment on table part_office_backfill_report is
  'Parts that had no office and no main office, filled from the lowest office id.';

alter table part_office_backfill_report enable row level security;
alter table part_office_backfill_report force row level security;
drop policy if exists part_office_backfill_report_shop on part_office_backfill_report;
create policy part_office_backfill_report_shop on part_office_backfill_report
  using (
    shop_id = current_setting('crok.shop_id', true)
    or current_setting('crok.install_scope', true) = 'on'
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    or current_setting('crok.install_scope', true) = 'on'
  );
