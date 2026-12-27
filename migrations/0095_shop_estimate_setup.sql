-- 0095. Shop estimating defaults, and a flag on sample catalog rows.
--
-- Print settings, tab lists (labor rates), terms, and letterhead logos were
-- stored under the person who saved them. Estimates are stored under the shop
-- id. This copies one set onto that shop id.
--
-- When several people in a shop have rows, the owner wins (the shop id itself,
-- or the owner role). Otherwise the most recently updated set wins. Tab lists
-- and print settings did not store a time; a missing time sorts last, then the
-- highest row id, then the later employee.
--
-- Old rows stay. Nothing is deleted.
-- If the shop id already has rows, those stay and nothing is copied over them.
-- Projects and the copied print settings are pointed at the copied terms and
-- logos so an open estimate still finds them. The old ids are left in place.
--
-- Sample catalog rows (the built-in materials file) are marked from_sample
-- when source_id is set. That column is only written by that file. Real parts
-- are not marked. Nothing is deleted here.

alter table parts add column if not exists from_sample boolean not null default false;

do $$
begin
  if to_regclass('public.parts') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'parts' and column_name = 'source_id'
     ) then
    update parts set from_sample = true
     where source_id is not null and from_sample = false;
  end if;
end $$;

create index if not exists parts_from_sample_idx on parts (user_id) where from_sample;

create table if not exists catalog_sample_state (
  shop_id text primary key,
  state text not null,
  at timestamptz not null default now()
);

do $$
begin
  if to_regclass('public.print_prefs') is not null then
    execute 'alter table print_prefs add column if not exists business_pct double precision not null default 0';
    execute 'alter table print_prefs add column if not exists business_tabs text not null default ''[]''';
    execute 'alter table print_prefs add column if not exists updated_at timestamptz';
  end if;
  if to_regclass('public.tab_items') is not null then
    execute 'alter table tab_items add column if not exists updated_at timestamptz';
  end if;
  if to_regclass('public.terms_docs') is not null then
    execute 'alter table terms_docs add column if not exists copied_from int';
  end if;
  if to_regclass('public.print_logos') is not null then
    execute 'alter table print_logos add column if not exists data bytea';
    execute 'alter table print_logos add column if not exists copied_from int';
    execute 'alter table print_logos add column if not exists created_at timestamptz not null default now()';
  end if;
end $$;

drop table if exists _crok_0095_winner;
create temp table _crok_0095_winner (
  kind text not null,
  shop_id text not null,
  user_id text not null,
  primary key (kind, shop_id)
);

do $$
begin
  if to_regclass('public.employees') is null then
    return;
  end if;

  if to_regclass('public.print_prefs') is not null then
    insert into _crok_0095_winner (kind, shop_id, user_id)
    select 'prefs', shop_id, user_id
    from (
      select shop_id, user_id,
             row_number() over (
               partition by shop_id
               order by is_owner desc, updated_at desc nulls last, row_id desc, employee_id desc, user_id desc
             ) as rn
      from (
        select s.shop_id,
               p.user_id,
               max(case
                 when p.user_id = s.shop_id or lower(trim(coalesce(e.role, ''))) = 'owner' then 1
                 else 0
               end) as is_owner,
               max(p.updated_at) as updated_at,
               0::bigint as row_id,
               coalesce(max(e.id), 0) as employee_id
        from (select distinct shop_id from employees where coalesce(shop_id, '') <> '') s
        join print_prefs p on (
          p.user_id = s.shop_id
          or exists (
            select 1 from employees e2
            where e2.shop_id = s.shop_id and e2.user_id = p.user_id
          )
        )
        left join employees e on e.shop_id = s.shop_id and e.user_id = p.user_id
        group by s.shop_id, p.user_id
      ) ranked
    ) picked
    where rn = 1
    on conflict do nothing;
  end if;

  if to_regclass('public.tab_items') is not null then
    insert into _crok_0095_winner (kind, shop_id, user_id)
    select 'tabs', shop_id, user_id
    from (
      select shop_id, user_id,
             row_number() over (
               partition by shop_id
               order by is_owner desc, updated_at desc nulls last, row_id desc, employee_id desc, user_id desc
             ) as rn
      from (
        select s.shop_id,
               t.user_id,
               max(case
                 when t.user_id = s.shop_id or lower(trim(coalesce(e.role, ''))) = 'owner' then 1
                 else 0
               end) as is_owner,
               max(t.updated_at) as updated_at,
               max(t.id)::bigint as row_id,
               coalesce(max(e.id), 0) as employee_id
        from (select distinct shop_id from employees where coalesce(shop_id, '') <> '') s
        join tab_items t on (
          t.user_id = s.shop_id
          or exists (
            select 1 from employees e2
            where e2.shop_id = s.shop_id and e2.user_id = t.user_id
          )
        )
        left join employees e on e.shop_id = s.shop_id and e.user_id = t.user_id
        group by s.shop_id, t.user_id
      ) ranked
    ) picked
    where rn = 1
    on conflict do nothing;
  end if;

  if to_regclass('public.terms_docs') is not null then
    insert into _crok_0095_winner (kind, shop_id, user_id)
    select 'terms', shop_id, user_id
    from (
      select shop_id, user_id,
             row_number() over (
               partition by shop_id
               order by is_owner desc, updated_at desc nulls last, row_id desc, employee_id desc, user_id desc
             ) as rn
      from (
        select s.shop_id,
               t.user_id,
               max(case
                 when t.user_id = s.shop_id or lower(trim(coalesce(e.role, ''))) = 'owner' then 1
                 else 0
               end) as is_owner,
               max(t.updated_at) as updated_at,
               max(t.id)::bigint as row_id,
               coalesce(max(e.id), 0) as employee_id
        from (select distinct shop_id from employees where coalesce(shop_id, '') <> '') s
        join terms_docs t on (
          t.user_id = s.shop_id
          or exists (
            select 1 from employees e2
            where e2.shop_id = s.shop_id and e2.user_id = t.user_id
          )
        )
        left join employees e on e.shop_id = s.shop_id and e.user_id = t.user_id
        group by s.shop_id, t.user_id
      ) ranked
    ) picked
    where rn = 1
    on conflict do nothing;
  end if;

  if to_regclass('public.print_logos') is not null then
    insert into _crok_0095_winner (kind, shop_id, user_id)
    select 'logos', shop_id, user_id
    from (
      select shop_id, user_id,
             row_number() over (
               partition by shop_id
               order by is_owner desc, updated_at desc nulls last, row_id desc, employee_id desc, user_id desc
             ) as rn
      from (
        select s.shop_id,
               l.user_id,
               max(case
                 when l.user_id = s.shop_id or lower(trim(coalesce(e.role, ''))) = 'owner' then 1
                 else 0
               end) as is_owner,
               max(l.created_at) as updated_at,
               max(l.id)::bigint as row_id,
               coalesce(max(e.id), 0) as employee_id
        from (select distinct shop_id from employees where coalesce(shop_id, '') <> '') s
        join print_logos l on (
          l.user_id = s.shop_id
          or exists (
            select 1 from employees e2
            where e2.shop_id = s.shop_id and e2.user_id = l.user_id
          )
        )
        left join employees e on e.shop_id = s.shop_id and e.user_id = l.user_id
        group by s.shop_id, l.user_id
      ) ranked
    ) picked
    where rn = 1
    on conflict do nothing;
  end if;
end $$;

insert into terms_docs (user_id, title, body, is_default, updated_at, copied_from)
select w.shop_id, t.title, t.body, t.is_default, t.updated_at, t.id
from _crok_0095_winner w
join terms_docs t on t.user_id = w.user_id
where w.kind = 'terms'
  and w.user_id <> w.shop_id
  and not exists (select 1 from terms_docs x where x.user_id = w.shop_id);

-- Letterhead and print settings are created on first use, not by an earlier
-- migration. Skip the copy when this database has never created them.
do $$
begin
  if to_regclass('public.print_logos') is not null then
    insert into print_logos (
      user_id, name, content_type, public_path, storage_key, is_default, created_at, data, copied_from
    )
    select w.shop_id, l.name, l.content_type, l.public_path, l.storage_key, l.is_default, l.created_at, l.data, l.id
    from _crok_0095_winner w
    join print_logos l on l.user_id = w.user_id
    where w.kind = 'logos'
      and w.user_id <> w.shop_id
      and not exists (select 1 from print_logos x where x.user_id = w.shop_id);
  end if;

  if to_regclass('public.print_prefs') is not null then
    insert into print_prefs (
      user_id, overhead_pct, profit_pct, tax_pct, tax_exempt,
      business_pct, business_tabs,
      print_show_parts, print_show_notes, print_show_sigs,
      print_valid_days, terms_id, print_logo_id, updated_at
    )
    select w.shop_id,
           p.overhead_pct, p.profit_pct, p.tax_pct, p.tax_exempt,
           p.business_pct, p.business_tabs,
           p.print_show_parts, p.print_show_notes, p.print_show_sigs,
           p.print_valid_days,
           p.terms_id,
           p.print_logo_id,
           p.updated_at
    from _crok_0095_winner w
    join print_prefs p on p.user_id = w.user_id
    where w.kind = 'prefs'
      and w.user_id <> w.shop_id
      and not exists (select 1 from print_prefs x where x.user_id = w.shop_id);
  end if;
end $$;

-- Point copied print settings at the copied terms and logos.
-- Then drop a pointer that still names someone else's row.
do $$
begin
  if to_regclass('public.print_prefs') is not null and to_regclass('public.terms_docs') is not null then
    update print_prefs p
    set terms_id = t.id
    from terms_docs t
    where t.user_id = p.user_id
      and t.copied_from is not null
      and p.terms_id = t.copied_from;

    update print_prefs p
    set terms_id = null
    where p.terms_id is not null
      and not exists (
        select 1 from terms_docs t where t.id = p.terms_id and t.user_id = p.user_id
      );
  end if;

  if to_regclass('public.print_logos') is not null and to_regclass('public.print_prefs') is not null then
    update print_prefs p
    set print_logo_id = l.id
    from print_logos l
    where l.user_id = p.user_id
      and l.copied_from is not null
      and p.print_logo_id = l.copied_from;

    update print_prefs p
    set print_logo_id = null
    where p.print_logo_id is not null
      and not exists (
        select 1 from print_logos l where l.id = p.print_logo_id and l.user_id = p.user_id
      );
  end if;
end $$;

insert into tab_items (
  user_id, section, code, name, description, uom, unit_cost, sort_order, active, updated_at
)
select w.shop_id, t.section, t.code, t.name, t.description, t.uom, t.unit_cost, t.sort_order, t.active, t.updated_at
from _crok_0095_winner w
join tab_items t on t.user_id = w.user_id
where w.kind = 'tabs'
  and w.user_id <> w.shop_id
  and not exists (select 1 from tab_items x where x.user_id = w.shop_id);

update projects p
set terms_id = t.id
from terms_docs t
where t.user_id = p.user_id
  and t.copied_from is not null
  and p.terms_id = t.copied_from;

do $$
begin
  if to_regclass('public.print_logos') is not null then
    update projects p
    set print_logo_id = l.id
    from print_logos l
    where l.user_id = p.user_id
      and l.copied_from is not null
      and p.print_logo_id = l.copied_from;
  end if;
end $$;

drop table if exists _crok_0095_winner;
