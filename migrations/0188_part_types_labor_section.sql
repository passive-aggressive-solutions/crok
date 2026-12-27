-- Company part types, and one Labor section per estimate.
--
-- Part types are not price catalogs. The old seed (Fasteners, Lumber, and
-- the rest of that list) is removed. Shops keep the industrial set below.
-- Existing parts are classified in one pass from part number, description,
-- manufacturer, and manufacturer part. A part that does not match stays
-- untyped (blank). Assemblies stay Assembly. No part row is deleted.
-- Catalog membership (parts.catalogs, catalog_prices, shop_catalogs) is not
-- changed.
--
-- The material line list showed the same Labor section twice: a blank choice
-- labeled Default (Labor), and the section itself labeled Labor (default).
-- Stored aliases of that same section (Labor (default), Default labor,
-- Default (Labor), Labor default) are folded into one row named Labor.
-- Lines, schedule rows, and job-material section text move to that row.
-- Then the extra row is removed.
--
-- Classification and the fold are set-based. There is no per-row join back
-- to parts. lock_timeout is 5 seconds and statement_timeout is 10 minutes,
-- local to the migrator's transaction.
--
-- 0156 is reserved. 0178 is unused. 0187 is claimed elsewhere and is not
-- used. This file is 0188.
-- Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '5s';
set local statement_timeout = '10min';

create or replace function crok_guess_part_type(
  part_number text,
  description text,
  manufacturer text,
  mfg_part text
) returns text
language sql
immutable
as $$
  with src as (
    select upper(concat_ws(' ',
      coalesce(part_number, ''),
      coalesce(description, ''),
      coalesce(manufacturer, ''),
      coalesce(mfg_part, '')
    )) as raw
  ),
  norm as (
    select raw, regexp_replace(raw, '[^A-Z0-9]+', '', 'g') as compact
    from src
  )
  select case
    when compact ~ '(^|[^0-9])1492(ACABLE|CABLE|CM)'
      or compact ~ '(^|[^0-9])(1585|889D|889N|1485)'
      or raw ~ 'PRE[ -]?WIRED'
      or raw ~ '(^|[^A-Z0-9])(CABLES?|CORDSETS?|CBL)([^A-Z0-9]|$)'
      then 'Wire/Cable'
    when raw ~ 'MOTOR STARTER|MANUAL STARTER|OVERLOAD RELAY'
      then 'Motor Starter'
    when compact ~ '(^|[^0-9])(1489|140G|140U|140M|1492SP|1492CB|1492FB)'
      or raw ~ 'CIRCUIT BREAKER|FUSE HOLDER|SUPPLEMENTARY PROTECTOR|CIRCUIT PROTECTOR'
      then 'Circuit Protection'
    when compact ~ '(^|[^0-9])1492'
      or raw ~ 'TERMINAL BLOCK'
      then 'Terminal Block'
    when compact ~ '(^|[^0-9])(2711|2715|2713)'
      or raw ~ 'PANELVIEW|PANEL VIEW'
      then 'HMI'
    when raw ~ 'POWERFLEX|POWER FLEX|KINETIX|VARIABLE FREQUENCY'
      or raw ~ '(^|[^A-Z])VFD([^A-Z]|$)'
      or compact ~ '(^|[^0-9])(25[AB]|22[ABCDF]|20[CDFGB])[A-Z0-9]'
      or compact ~ '(^|[^0-9])(2198|2094|2097|2098)'
      then 'Drive/VFD'
    when compact ~ '(^|[^0-9])1606'
      or compact ~ '(^|[^0-9])1756P[ABC]'
      or compact ~ '(^|[^0-9])1769P[AB]'
      or (raw ~ 'POWER SUPPLY' and raw !~ 'POWERFLEX')
      then 'Power Supply'
    when compact ~ '(^|[^0-9])1756(EN|CN|DHRIO|RIO)'
      or compact ~ '(^|[^0-9])(1783|1734AENT|5069AENT)'
      or raw ~ 'STRATIX|ETHERNET SWITCH'
      then 'Network/Comms'
    when compact ~ '(^|[^0-9])(1756L|1769L|1768L|5069L|1766L|1747L|1785L|2080LC)'
      or raw ~ 'COMPACTLOGIX|MICROLOGIX|GUARDLOGIX'
      or (raw ~ 'CONTROLLOGIX' and raw ~ 'PROCESSOR|CPU')
      then 'PLC'
    when compact ~ '(^|[^0-9])1756(IF|OF|IB|OB|OW|IA|IM|OX|IR|IT|IH|HSC)'
      or compact ~ '(^|[^0-9])1756[IO][A-Z0-9]'
      or compact ~ '(^|[^0-9])1769(IF|OF|IQ|IB|OB|IA|OA|OW|IT|IR)'
      or compact ~ '(^|[^0-9])1769[IO][A-Z0-9]'
      or compact ~ '(^|[^0-9])5069(IF|OF|IB|OB|IY|OW|IA)'
      or compact ~ '(^|[^0-9])5069[IO][A-Z0-9]'
      or compact ~ '(^|[^0-9])(1734|1794|1746|1771|1762)[A-Z]'
      or raw ~ 'POINT I/O|FLEX I/O|INPUT MODULE|OUTPUT MODULE'
      then 'I/O Module'
    when compact ~ '(^|[^0-9])193'
      or compact ~ '(^|[^0-9])190E'
      then 'Motor Starter'
    when raw ~ 'CONTACTOR'
      or compact ~ '(^|[^0-9])(100C|100D|100K|100S|104C|700H)'
      or (raw ~ '(^|[^A-Z])RELAYS?([^A-Z]|$)' and raw ~ 'CONTROL|POLE|COIL|SOCKET')
      then 'Contactor/Relay'
    when raw ~ 'PUSHBUTTON|PUSH BUTTON|PILOT LIGHT|SELECTOR SWITCH'
      or compact ~ '(^|[^0-9])800[FTHM]'
      or compact ~ '(^|[^0-9])855[TP]'
      then 'Pushbutton/Pilot Light'
    when raw ~ 'PROXIMITY|PHOTOEYE|PHOTOELECTRIC|PHOTO EYE'
      or raw ~ '(^|[^A-Z])SENSORS?([^A-Z]|$)'
      or compact ~ '(^|[^0-9])(42EF|42JT|42G[A-Z0-9]|871C|872C|875C|844[A-Z]|845[A-Z])'
      then 'Sensor'
    when raw ~ '(^|[^A-Z])ENCLOSURE([^A-Z]|$)'
      then 'Enclosure'
    else ''
  end
  from norm
$$;

update parts p
   set part_type = g.guess,
       section = g.guess
  from (
    select id,
           crok_guess_part_type(part_number, description, manufacturer, mfg_part) as guess
      from parts
     where coalesce(is_assembly, false) = false
  ) g
 where p.id = g.id
   and coalesce(p.is_assembly, false) = false
   and (p.part_type is distinct from g.guess or p.section is distinct from g.guess);

delete from part_types
 where name <> 'Assembly'
   and name not in (
     'PLC',
     'I/O Module',
     'HMI',
     'Power Supply',
     'Drive/VFD',
     'Motor Starter',
     'Contactor/Relay',
     'Circuit Protection',
     'Terminal Block',
     'Wire/Cable',
     'Enclosure',
     'Network/Comms',
     'Sensor',
     'Pushbutton/Pilot Light',
     'Misc'
   );

insert into part_types (user_id, name, sort_order)
select shops.user_id, t.name, t.sort_order
  from (
    select distinct user_id from parts
    union
    select distinct user_id from part_types
  ) shops
  cross join (
    values
      ('PLC', 1),
      ('I/O Module', 2),
      ('HMI', 3),
      ('Power Supply', 4),
      ('Drive/VFD', 5),
      ('Motor Starter', 6),
      ('Contactor/Relay', 7),
      ('Circuit Protection', 8),
      ('Terminal Block', 9),
      ('Wire/Cable', 10),
      ('Enclosure', 11),
      ('Network/Comms', 12),
      ('Sensor', 13),
      ('Pushbutton/Pilot Light', 14),
      ('Misc', 15)
  ) as t(name, sort_order)
 where not exists (
   select 1 from part_types p
    where p.user_id = shops.user_id and p.name = t.name
 );

update part_types p
   set sort_order = t.sort_order
  from (
    values
      ('PLC', 1),
      ('I/O Module', 2),
      ('HMI', 3),
      ('Power Supply', 4),
      ('Drive/VFD', 5),
      ('Motor Starter', 6),
      ('Contactor/Relay', 7),
      ('Circuit Protection', 8),
      ('Terminal Block', 9),
      ('Wire/Cable', 10),
      ('Enclosure', 11),
      ('Network/Comms', 12),
      ('Sensor', 13),
      ('Pushbutton/Pilot Light', 14),
      ('Misc', 15)
  ) as t(name, sort_order)
 where p.name = t.name
   and p.sort_order is distinct from t.sort_order;

create index if not exists parts_user_part_type_idx on parts (user_id, part_type);

-- Fold duplicate Labor section labels. The accepted-estimate lock is off
-- only for this repair, then turned back on. A shop with one Labor row is
-- unchanged. Alias-only rows are renamed to Labor. The whole fold is skipped
-- when estimate_sections is not there yet (0174 creates it, and one test
-- applies later files first).

do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  if exists (select 1 from pg_trigger where tgname = 'estimate_sections_accepted_estimate_frozen') then
    alter table estimate_sections disable trigger estimate_sections_accepted_estimate_frozen;
  end if;
  if to_regclass('public.line_items') is not null
     and exists (select 1 from pg_trigger where tgname = 'line_items_accepted_estimate_frozen') then
    alter table line_items disable trigger line_items_accepted_estimate_frozen;
  end if;

  drop table if exists mig_0188_labor;
  create temp table mig_0188_labor (
    project_id int not null,
    section_id int not null,
    keep boolean not null default false,
    was_default boolean not null default false,
    primary key (section_id)
  );

  insert into mig_0188_labor (project_id, section_id, keep, was_default)
  select s.project_id, s.id, false, s.is_default
    from estimate_sections s
   where lower(btrim(s.name)) in (
     'labor',
     'labor (default)',
     'default labor',
     'default (labor)',
     'labor default'
   );

  update mig_0188_labor m
     set keep = true
    from (
      select distinct on (s.project_id) s.id as section_id
        from estimate_sections s
        join mig_0188_labor l on l.section_id = s.id
       order by s.project_id,
         case when lower(btrim(s.name)) = 'labor' then 0 else 1 end,
         s.is_default desc,
         s.sort_order,
         s.id
    ) winner
   where m.section_id = winner.section_id;

  if to_regclass('public.line_items') is not null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'line_items' and column_name = 'estimate_section_id'
     ) then
    update line_items li
       set estimate_section_id = k.section_id
      from mig_0188_labor d
      join mig_0188_labor k on k.project_id = d.project_id and k.keep
     where not d.keep
       and li.estimate_section_id = d.section_id
       and li.estimate_section_id is distinct from k.section_id;
  end if;

  if to_regclass('public.line_items') is not null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'line_items' and column_name = 'section'
     ) then
    update line_items
       set section = 'Labor'
     where lower(btrim(section)) in (
       'labor (default)',
       'default labor',
       'default (labor)',
       'labor default'
     );
  end if;

  if to_regclass('public.schedule_items') is not null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'schedule_items' and column_name = 'estimate_section_id'
     ) then
    update schedule_items si
       set estimate_section_id = k.section_id
      from mig_0188_labor d
      join mig_0188_labor k on k.project_id = d.project_id and k.keep
     where not d.keep
       and si.estimate_section_id = d.section_id
       and si.estimate_section_id is distinct from k.section_id;
  end if;

  if to_regclass('public.job_materials') is not null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'job_materials' and column_name = 'section'
     ) then
    update job_materials
       set section = 'Labor'
     where lower(btrim(section)) in (
       'labor (default)',
       'default labor',
       'default (labor)',
       'labor default'
     );
  end if;

  delete from estimate_sections s
   using mig_0188_labor d
   where s.id = d.section_id
     and not d.keep;

  update estimate_sections s
     set name = 'Labor'
    from mig_0188_labor k
   where k.keep
     and k.section_id = s.id
     and lower(btrim(s.name)) <> 'labor';

  update estimate_sections s
     set is_default = (s.id = k.section_id)
    from (
      select l.project_id, l.section_id
        from mig_0188_labor l
       where l.keep
         and exists (
           select 1 from mig_0188_labor a
            where a.project_id = l.project_id
              and a.was_default
         )
    ) k
   where s.project_id = k.project_id
     and s.is_default is distinct from (s.id = k.section_id);

  drop table if exists mig_0188_labor;

  if exists (select 1 from pg_trigger where tgname = 'estimate_sections_accepted_estimate_frozen') then
    alter table estimate_sections enable trigger estimate_sections_accepted_estimate_frozen;
  end if;
  if exists (select 1 from pg_trigger where tgname = 'line_items_accepted_estimate_frozen') then
    alter table line_items enable trigger line_items_accepted_estimate_frozen;
  end if;
end $$;
