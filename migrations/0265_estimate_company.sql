-- Company column for Estimating roots.
-- A row is filled only when its company is clean:
--   the stored user id is already a shop id, or
--   that person sits in exactly one shop.
-- Anything else is left untouched and listed in estimate_shop_backfill_report
-- (one row per id; count the rows). A second shop, a blank user, a person
-- with no seat, and a part-number or estimate-number collision are not guesses.
-- No NOT NULL. Existing shop_id values are not rewritten.
-- The accepted-estimate freeze stays on. This file replaces that function
-- before the fill so the only allowed change on a frozen bid is shop_id
-- going from null to a value.
--
-- 0264 is the active shop. 0156 is reserved. 0178 is unused. 0187 stays empty.
-- This file is 0265.
-- Applied once, in basename order, by scripts/migrate.mjs.
-- Down path: migrations/down/0265_estimate_company.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '10min';

alter table projects add column if not exists shop_id text;
alter table parts add column if not exists shop_id text;
alter table terms_docs add column if not exists shop_id text;
alter table score_cards add column if not exists shop_id text;
alter table tab_items add column if not exists shop_id text;
alter table print_logos add column if not exists shop_id text;
alter table industry_types add column if not exists shop_id text;
alter table part_types add column if not exists shop_id text;
alter table bid_uploads add column if not exists shop_id text;

create table if not exists estimate_shop_backfill_report (
  id bigserial primary key,
  table_name text not null,
  row_id text not null,
  user_id text,
  class text not null,
  created_at timestamptz not null default now(),
  constraint estimate_shop_backfill_report_class_chk check (
    class in ('blank_user', 'ambiguous_seat', 'unassigned', 'number_collision')
  )
);

create index if not exists estimate_shop_backfill_report_table_idx
  on estimate_shop_backfill_report (table_name, row_id);

comment on table estimate_shop_backfill_report is
  'Rows whose company was not clean. One row per id. count(*) is the count.';

-- The fill updates projects. The freeze trigger on that table refuses every
-- update of an accepted or submitted estimate. Allow only shop_id, null to a
-- value, with every other column unchanged. Do not disable the trigger.
-- Revisions, sections, lines, part lists, attachments, and shop files are not
-- updated by this fill, so their branches of this function stay as they were.
-- bid_state arrives in 0174. A replay that has not applied 0174 keeps the
-- older guard. A shop that has applied 0174 gets this body before the fill.
do $crok_0265_freeze$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    execute $fn$
create or replace function crok_accepted_estimate_frozen() returns trigger
language plpgsql as $accepted$
declare
  parent_id int;
  parent_state text;
  dest_state text;
  held text;
begin
  if tg_op = 'DELETE' and crok_row_is_expired_demo(to_jsonb(old)) then
    return old;
  end if;
  if tg_table_name = 'projects' then
    if tg_op = 'DELETE' then
      if old.bid_state in ('published', 'accepted') then
        if old.bid_state = 'accepted' then
          raise exception 'This estimate was accepted. Create a revision to change it.';
        end if;
        raise exception 'This revision was submitted. Create a revision to change it.';
      end if;
      return old;
    end if;
    if old.status is distinct from 'estimate' and new.status = 'estimate' then
      raise exception 'A job stays a job.';
    end if;
    -- Company fill. shop_id was null and is now a value, and nothing else moved.
    -- Accepted and submitted bids stay frozen for every other change.
    if tg_op = 'UPDATE'
       and old.shop_id is null
       and new.shop_id is not null
       and (to_jsonb(old) - 'shop_id') = (to_jsonb(new) - 'shop_id') then
      return new;
    end if;
    if old.bid_state = 'accepted' then
      raise exception 'This estimate was accepted. Create a revision to change it.';
    end if;
    if old.bid_state = 'published' then
      if new.bid_state in ('draft', 'accepted')
         and (to_jsonb(old) - 'bid_state') is not distinct from (to_jsonb(new) - 'bid_state') then
        return new;
      end if;
      -- How the proposal prints. Numbers on a submitted revision stay frozen.
      if new.bid_state is not distinct from old.bid_state
         and (to_jsonb(old) - 'proposal_show') is not distinct from (to_jsonb(new) - 'proposal_show') then
        return new;
      end if;
      raise exception 'This revision was submitted. Create a revision to change it.';
    end if;
    return new;
  end if;

  if tg_table_name = 'shop_files' then
    if tg_op = 'INSERT' then
      if new.project_id is not null then
        select bid_state into parent_state from projects where id = new.project_id;
        if parent_state in ('published', 'accepted') then
          if parent_state = 'accepted' then
            raise exception 'This estimate was accepted. Create a revision to change it.';
          end if;
          raise exception 'This revision was submitted. Create a revision to change it.';
        end if;
      end if;
      return new;
    end if;
    if old.project_id is null then
      if tg_op = 'UPDATE' and new.project_id is not null then
        select bid_state into parent_state from projects where id = new.project_id;
        if parent_state in ('published', 'accepted') then
          if parent_state = 'accepted' then
            raise exception 'This estimate was accepted. Create a revision to change it.';
          end if;
          raise exception 'This revision was submitted. Create a revision to change it.';
        end if;
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    select bid_state into parent_state from projects where id = old.project_id;
    if parent_state is null or parent_state = 'draft' then
      if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id and new.project_id is not null then
        select bid_state into dest_state from projects where id = new.project_id;
        if dest_state in ('published', 'accepted') then
          if dest_state = 'accepted' then
            raise exception 'This estimate was accepted. Create a revision to change it.';
          end if;
          raise exception 'This revision was submitted. Create a revision to change it.';
        end if;
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    held := case when parent_state = 'accepted'
      then 'This estimate was accepted. Create a revision to change it.'
      else 'This revision was submitted. Create a revision to change it.'
    end;
    if tg_op = 'DELETE' or new.project_id is distinct from old.project_id then
      raise exception '%', held;
    end if;
    if (to_jsonb(old) - 'data' - 'host_id' - 'sha256' - 'moved_at' - 'volume_id' - 'volume_shop' - 'shop_id')
       is distinct from
       (to_jsonb(new) - 'data' - 'host_id' - 'sha256' - 'moved_at' - 'volume_id' - 'volume_shop' - 'shop_id') then
      raise exception '%', held;
    end if;
    return new;
  end if;

  if tg_table_name = 'estimate_revisions' then
    if tg_op = 'INSERT' then
      select bid_state into parent_state from projects where id = new.project_id;
      if parent_state in ('published', 'accepted') then
        if parent_state = 'accepted' then
          raise exception 'This estimate was accepted. Create a revision to change it.';
        end if;
        raise exception 'This revision was submitted. Create a revision to change it.';
      end if;
      return new;
    end if;
    if old.status in ('published', 'purchased') then
      select bid_state into parent_state from projects where id = old.project_id;
      if tg_op = 'DELETE' then
        if old.status = 'purchased' or parent_state = 'accepted' then
          raise exception 'This estimate was accepted. Create a revision to change it.';
        end if;
        raise exception 'This revision was submitted. Create a revision to change it.';
      end if;
      if old.status = 'published' and new.status = 'purchased'
         and (to_jsonb(old) - 'status') is not distinct from (to_jsonb(new) - 'status') then
        return new;
      end if;
      if old.status = 'purchased' or parent_state = 'accepted' then
        raise exception 'This estimate was accepted. Create a revision to change it.';
      end if;
      raise exception 'This revision was submitted. Create a revision to change it.';
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    parent_id := old.project_id;
  else
    parent_id := new.project_id;
  end if;
  select bid_state into parent_state from projects where id = parent_id;
  if tg_op = 'UPDATE' and old.project_id is distinct from new.project_id then
    select bid_state into dest_state from projects where id = old.project_id;
    if dest_state in ('published', 'accepted') then
      parent_state := dest_state;
    end if;
  end if;
  if parent_state in ('published', 'accepted') then
    held := case when parent_state = 'accepted'
      then 'This estimate was accepted. Create a revision to change it.'
      else 'This revision was submitted. Create a revision to change it.'
    end;
    if tg_table_name = 'attachments'
       and tg_op = 'UPDATE'
       and old.project_id = new.project_id
       and (to_jsonb(old) - 'data' - 'storage_key' - 'volume_id' - 'volume_key' - 'file_sha256')
           is not distinct from
           (to_jsonb(new) - 'data' - 'storage_key' - 'volume_id' - 'volume_key' - 'file_sha256') then
      return new;
    end if;
    raise exception '%', held;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$accepted$;
$fn$;
  end if;
end
$crok_0265_freeze$;

do $crok_0265$
declare
  rel text;
  src text;
  n int;
begin
  -- Second apply: the report is already forced. The install setting lets this
  -- transaction replace the list. A shop transaction does not set it.
  perform set_config('crok.install_scope', 'on', true);
  create temp table _crok_0265_shops (shop_id text primary key) on commit drop;
  create temp table _crok_0265_seats (
    user_id text primary key,
    shop_id text not null,
    n int not null
  ) on commit drop;
  create temp table _crok_0265_prop (
    table_name text not null,
    row_id text not null,
    user_id text,
    shop_id text,
    collision_key text,
    class text not null
  ) on commit drop;

  foreach src in array array[
    'employees',
    'company',
    'shop_roles',
    'field_jobs',
    'estimate_number_formats',
    'assembly_tab_labels'
  ]
  loop
    if to_regclass('public.' || src) is null then
      continue;
    end if;
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = src and column_name = 'shop_id'
    ) then
      continue;
    end if;
    execute format(
      'insert into _crok_0265_shops (shop_id)
       select distinct btrim(shop_id) from %I
       where coalesce(btrim(shop_id), '''') <> '''' and btrim(shop_id) <> ''*''
       on conflict do nothing',
      src
    );
  end loop;

  if to_regclass('public.employees') is not null then
    insert into _crok_0265_seats (user_id, shop_id, n)
    select user_id, min(btrim(shop_id)), count(distinct btrim(shop_id))::int
    from employees
    where coalesce(btrim(user_id), '') <> ''
      and coalesce(btrim(shop_id), '') <> ''
      and btrim(shop_id) <> '*'
    group by user_id;
  end if;

  if to_regclass('public.projects') is not null then
    insert into _crok_0265_prop (table_name, row_id, user_id, shop_id, collision_key, class)
    select 'projects', id::text, user_id, proposed,
      case when proposed is not null then proposed || E'\x1f' || coalesce(number, '') else null end,
      case
        when proposed is not null and user_id_is_shop then 'user_id_is_shop'
        when proposed is not null then 'single_seat'
        when blank_user then 'blank_user'
        when coalesce(seat_n, 0) > 1 then 'ambiguous_seat'
        else 'unassigned'
      end
    from (
      select p.id, p.user_id, p.number, seat.n as seat_n,
        coalesce(btrim(p.user_id), '') = '' or btrim(p.user_id) = '*' as blank_user,
        exists (select 1 from _crok_0265_shops s where s.shop_id = btrim(p.user_id)) as user_id_is_shop,
        case
          when coalesce(btrim(p.user_id), '') = '' or btrim(p.user_id) = '*' then null
          when exists (select 1 from _crok_0265_shops s where s.shop_id = btrim(p.user_id)) then btrim(p.user_id)
          when seat.n = 1 then seat.shop_id
          else null
        end as proposed
      from projects p
      left join _crok_0265_seats seat on seat.user_id = p.user_id
      where p.shop_id is null
    ) raw;
  end if;

  if to_regclass('public.parts') is not null then
    insert into _crok_0265_prop (table_name, row_id, user_id, shop_id, collision_key, class)
    select 'parts', id::text, user_id, proposed,
      case
        when proposed is not null then proposed || E'\x1f' || btrim(coalesce(part_number, '')) || E'\x1f' || asm
        else null
      end,
      case
        when proposed is not null and user_id_is_shop then 'user_id_is_shop'
        when proposed is not null then 'single_seat'
        when blank_user then 'blank_user'
        when coalesce(seat_n, 0) > 1 then 'ambiguous_seat'
        else 'unassigned'
      end
    from (
      select p.id, p.user_id, p.part_number, seat.n as seat_n,
        case when coalesce(p.is_assembly, false) then 'a' else 'm' end as asm,
        coalesce(btrim(p.user_id), '') = '' or btrim(p.user_id) = '*' as blank_user,
        exists (select 1 from _crok_0265_shops s where s.shop_id = btrim(p.user_id)) as user_id_is_shop,
        case
          when coalesce(btrim(p.user_id), '') = '' or btrim(p.user_id) = '*' then null
          when exists (select 1 from _crok_0265_shops s where s.shop_id = btrim(p.user_id)) then btrim(p.user_id)
          when seat.n = 1 then seat.shop_id
          else null
        end as proposed
      from parts p
      left join _crok_0265_seats seat on seat.user_id = p.user_id
      where p.shop_id is null
    ) raw;
  end if;

  foreach rel in array array[
    'terms_docs',
    'score_cards',
    'tab_items',
    'print_logos',
    'industry_types',
    'part_types',
    'bid_uploads'
  ]
  loop
    if to_regclass('public.' || rel) is null then
      continue;
    end if;
    execute format($q$
      insert into _crok_0265_prop (table_name, row_id, user_id, shop_id, collision_key, class)
      select %L, t.id::text, t.user_id,
        case
          when coalesce(btrim(t.user_id), '') = '' or btrim(t.user_id) = '*' then null
          when exists (select 1 from _crok_0265_shops s where s.shop_id = btrim(t.user_id)) then btrim(t.user_id)
          when seat.n = 1 then seat.shop_id
          else null
        end,
        null,
        case
          when coalesce(btrim(t.user_id), '') = '' or btrim(t.user_id) = '*' then 'blank_user'
          when exists (select 1 from _crok_0265_shops s where s.shop_id = btrim(t.user_id)) then 'user_id_is_shop'
          when seat.n = 1 then 'single_seat'
          when coalesce(seat.n, 0) > 1 then 'ambiguous_seat'
          else 'unassigned'
        end
      from %I t
      left join _crok_0265_seats seat on seat.user_id = t.user_id
      where t.shop_id is null
    $q$, rel, rel);
  end loop;

  update _crok_0265_prop p
     set class = 'number_collision',
         shop_id = null
    from (
      select table_name, collision_key
      from _crok_0265_prop
      where shop_id is not null and collision_key is not null
      group by table_name, collision_key
      having count(*) > 1
    ) bad
   where p.table_name = bad.table_name
     and p.collision_key = bad.collision_key;

  foreach rel in array array[
    'projects',
    'parts',
    'terms_docs',
    'score_cards',
    'tab_items',
    'print_logos',
    'industry_types',
    'part_types',
    'bid_uploads'
  ]
  loop
    if to_regclass('public.' || rel) is null then
      continue;
    end if;
    execute format(
      'update %I t
          set shop_id = prop.shop_id
         from _crok_0265_prop prop
        where prop.table_name = %L
          and prop.row_id = t.id::text
          and prop.shop_id is not null
          and t.shop_id is null',
      rel, rel
    );
  end loop;

  delete from estimate_shop_backfill_report;
  insert into estimate_shop_backfill_report (table_name, row_id, user_id, class)
  select table_name, row_id, user_id, class
  from _crok_0265_prop
  where shop_id is null;

  select count(*)::int into n from estimate_shop_backfill_report;
  raise notice 'estimate shop backfill untouched: %', n;
end
$crok_0265$;

create index if not exists projects_shop_id_idx on projects (shop_id, id) where shop_id is not null;
create index if not exists projects_shop_number_idx on projects (shop_id, number) where shop_id is not null;
create index if not exists parts_shop_id_idx on parts (shop_id, id) where shop_id is not null;
create index if not exists terms_docs_shop_id_idx on terms_docs (shop_id, id) where shop_id is not null;
create index if not exists score_cards_shop_id_idx on score_cards (shop_id, id) where shop_id is not null;
create index if not exists tab_items_shop_id_idx on tab_items (shop_id, id) where shop_id is not null;
create index if not exists print_logos_shop_id_idx on print_logos (shop_id, id) where shop_id is not null;
create index if not exists industry_types_shop_id_idx on industry_types (shop_id, id) where shop_id is not null;
create index if not exists part_types_shop_id_idx on part_types (shop_id, id) where shop_id is not null;
create index if not exists bid_uploads_shop_id_idx on bid_uploads (shop_id, id) where shop_id is not null;

analyze projects;
analyze parts;
analyze terms_docs;
analyze score_cards;
analyze tab_items;
analyze print_logos;
analyze industry_types;
analyze part_types;
analyze bid_uploads;

-- Operator list. No shop column. Only an install-scoped transaction sees it.
alter table estimate_shop_backfill_report enable row level security;
alter table estimate_shop_backfill_report force row level security;
drop policy if exists estimate_shop_backfill_report_install on estimate_shop_backfill_report;
create policy estimate_shop_backfill_report_install on estimate_shop_backfill_report
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
