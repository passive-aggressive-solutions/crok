-- Each shop chooses how the next estimate is numbered, and separately how
-- the next job is numbered. Prefix (E-, H-, or none), zero-pad width, and an
-- optional year with its separator. The year can sit after the number
-- (E-0010-2026) or before it (2026-0001). The counter only moves forward.
-- Estimates and jobs already saved keep their numbers. This does not rewrite
-- projects.number, projects.seq, or field_jobs.number. A won estimate can
-- later be given a job number by the app. The original estimate number is
-- stored in projects.estimate_number. Existing rows leave that column empty.
--
-- A shop starts from its newest number of that kind when the number can be
-- read. Otherwise an estimate keeps the plain style (000111-2026) and a job
-- keeps the plain style (2026-000001).
--
-- The app connects as the table owner. The owner bypasses row security
-- unless it is forced. A missing crok.shop_id matches nothing (fail closed).
-- The app sets crok.shop_id and crok.user_id with set_config for each
-- statement. This does not create a role. A superuser or BYPASSRLS still
-- bypasses. Production crok must be neither.

create table if not exists estimate_number_formats (
  shop_id text not null,
  kind text not null default 'estimate',
  prefix text not null default '',
  pad_width int not null default 6,
  year_suffix boolean not null default true,
  year_sep text not null default '-',
  year_first boolean not null default false,
  next_seq bigint not null default 1,
  primary key (shop_id, kind),
  constraint estimate_number_formats_kind check (kind in ('estimate', 'job')),
  constraint estimate_number_formats_prefix_len check (char_length(prefix) <= 12),
  constraint estimate_number_formats_width check (pad_width between 1 and 12),
  constraint estimate_number_formats_sep_len check (char_length(year_sep) <= 3),
  constraint estimate_number_formats_next check (next_seq >= 1),
  constraint estimate_number_formats_year_place check (not (year_suffix and year_first))
);

-- Empty for every row that already exists. The app fills it when an estimate
-- is marked won, and never clears it.
do $$
begin
  if to_regclass('public.projects') is null then
    return;
  end if;
  alter table projects add column if not exists estimate_number text;
  execute 'create unique index if not exists projects_user_estimate_number_uidx on projects (user_id, estimate_number) where estimate_number is not null';
end $$;

drop function if exists estimate_number_text(text, int, boolean, text, bigint, int);
drop function if exists estimate_number_text(text, int, boolean, text, bigint, int, boolean);
create or replace function estimate_number_text(
  p_prefix text,
  p_width int,
  p_year boolean,
  p_sep text,
  p_seq bigint,
  p_year_n int,
  p_year_first boolean default false
) returns text
language sql immutable as $$
  select case
    when p_year_first then
      coalesce(p_year_n::text, '') || coalesce(p_sep, '') || coalesce(p_prefix, '')
        || case
             when char_length(p_seq::text) >= greatest(p_width, 1) then p_seq::text
             else lpad(p_seq::text, greatest(p_width, 1), '0')
           end
    else
      coalesce(p_prefix, '')
        || case
             when char_length(p_seq::text) >= greatest(p_width, 1) then p_seq::text
             else lpad(p_seq::text, greatest(p_width, 1), '0')
           end
        || case when p_year then coalesce(p_sep, '') || p_year_n::text else '' end
  end;
$$;

-- One estimate number, if it has a non-digit prefix and a digit run,
-- with an optional separator and a four-digit year from 1990 to 2100.
create or replace function estimate_number_infer(raw text)
returns table (prefix text, pad_width int, year_suffix boolean, year_sep text, seq bigint)
language plpgsql immutable as $$
declare
  s text := btrim(coalesce(raw, ''));
  year_txt text;
  year_n int;
  rest text;
  sep text := '';
  digits text := '';
  pre text;
  i int;
  ch text;
begin
  if s = '' then
    return;
  end if;

  if char_length(s) >= 6 then
    year_txt := substring(s from char_length(s) - 3);
    if year_txt ~ '^[0-9]{4}$' then
      year_n := year_txt::int;
      if year_n between 1990 and 2100 then
        rest := substring(s from 1 for char_length(s) - 4);
        sep := '';
        while char_length(rest) > 0 and char_length(sep) < 3 loop
          ch := substring(rest from char_length(rest) for 1);
          exit when ch ~ '^[0-9]$';
          sep := ch || sep;
          rest := substring(rest from 1 for char_length(rest) - 1);
        end loop;
        if char_length(sep) between 1 and 3
           and char_length(rest) > 0
           and substring(rest from char_length(rest) for 1) ~ '^[0-9]$' then
          i := char_length(rest);
          digits := '';
          while i > 0 and substring(rest from i for 1) ~ '^[0-9]$' loop
            digits := substring(rest from i for 1) || digits;
            i := i - 1;
          end loop;
          pre := substring(rest from 1 for i);
          if digits <> ''
             and char_length(digits) between 1 and 12
             and pre !~ '[0-9]'
             and char_length(pre) <= 12 then
            prefix := pre;
            pad_width := char_length(digits);
            year_suffix := true;
            year_sep := sep;
            seq := digits::bigint;
            return next;
            return;
          end if;
        end if;
      end if;
    end if;
  end if;

  i := char_length(s);
  digits := '';
  while i > 0 and substring(s from i for 1) ~ '^[0-9]$' loop
    digits := substring(s from i for 1) || digits;
    i := i - 1;
  end loop;
  pre := substring(s from 1 for i);
  if digits <> ''
     and char_length(digits) between 1 and 12
     and pre !~ '[0-9]'
     and char_length(pre) <= 12 then
    prefix := pre;
    pad_width := char_length(digits);
    year_suffix := false;
    year_sep := '-';
    seq := digits::bigint;
    return next;
  end if;
end $$;

-- A job number: the estimate shape, or a year at the front (2026-0001, 2026-L001).
create or replace function job_number_infer(raw text)
returns table (prefix text, pad_width int, year_suffix boolean, year_sep text, year_first boolean, seq bigint)
language plpgsql immutable as $$
declare
  inf record;
  s text := btrim(coalesce(raw, ''));
  year_txt text;
  year_n int;
  rest text;
  sep text := '';
  digits text := '';
  pre text := '';
  i int;
  ch text;
begin
  select * into inf from estimate_number_infer(s);
  if found then
    prefix := coalesce(inf.prefix, '');
    pad_width := inf.pad_width;
    year_suffix := coalesce(inf.year_suffix, false);
    year_sep := coalesce(inf.year_sep, '-');
    year_first := false;
    seq := inf.seq;
    return next;
    return;
  end if;

  if char_length(s) < 6 then
    return;
  end if;
  year_txt := substring(s from 1 for 4);
  if year_txt !~ '^[0-9]{4}$' then
    return;
  end if;
  year_n := year_txt::int;
  if year_n < 1990 or year_n > 2100 then
    return;
  end if;
  rest := substring(s from 5);
  -- Punctuation after the year is the separator. Letters stay with the prefix (2026-L001).
  while char_length(rest) > 0 and char_length(sep) < 3 loop
    ch := substring(rest from 1 for 1);
    exit when ch ~ '^[0-9A-Za-z]$';
    sep := sep || ch;
    rest := substring(rest from 2);
  end loop;
  if char_length(sep) < 1 or rest = '' then
    return;
  end if;
  i := 1;
  while i <= char_length(rest) and substring(rest from i for 1) !~ '^[0-9]$' loop
    pre := pre || substring(rest from i for 1);
    i := i + 1;
  end loop;
  digits := substring(rest from i);
  if digits = '' or digits !~ '^[0-9]+$' then
    return;
  end if;
  if char_length(digits) > 12 or char_length(pre) > 12 or pre ~ '[0-9]' then
    return;
  end if;
  prefix := pre;
  pad_width := char_length(digits);
  year_suffix := false;
  year_sep := sep;
  year_first := true;
  seq := digits::bigint;
  return next;
end $$;

-- Insert this shop's format once, for estimates or for jobs.
-- A row that is already there is left alone, so a later run cannot
-- move the counter backward or renumber anything.
create or replace function shop_number_ensure(p_shop text, p_kind text) returns void
language plpgsql as $$
declare
  latest text;
  use_prefix text := '';
  use_width int := 6;
  use_year boolean := true;
  use_sep text := '-';
  use_first boolean := false;
  nxt bigint := 1;
  bumped int := 0;
  y_now int;
  hit boolean;
  n record;
  part record;
  src text;
begin
  if p_shop is null or btrim(p_shop) = '' then
    return;
  end if;
  if p_kind not in ('estimate', 'job') then
    return;
  end if;
  if exists (
    select 1 from estimate_number_formats
     where shop_id = p_shop and kind = p_kind
  ) then
    return;
  end if;

  if p_kind = 'job' then
    use_year := false;
    use_first := true;
    src := 'field_jobs';
  else
    src := 'projects';
  end if;

  if to_regclass('public.' || src) is null then
    insert into estimate_number_formats (shop_id, kind, year_suffix, year_first)
    values (p_shop, p_kind, use_year, use_first)
    on conflict (shop_id, kind) do nothing;
    return;
  end if;

  if p_kind = 'job' then
    select f.number into latest
      from field_jobs f
     where coalesce(nullif(btrim(f.shop_id), ''), f.user_id) = p_shop
     order by f.created_at desc nulls last, f.id desc
     limit 1;
    select * into part from job_number_infer(latest);
  else
    select coalesce(p.estimate_number, p.number) into latest
      from projects p
     where p.user_id = p_shop
     order by p.created_at desc nulls last, p.id desc
     limit 1;
    select i.prefix, i.pad_width, i.year_suffix, i.year_sep, false as year_first, i.seq
      into part
      from estimate_number_infer(latest) i;
  end if;

  if found
     and part.pad_width between 1 and 12
     and char_length(coalesce(part.prefix, '')) <= 12 then
    use_prefix := coalesce(part.prefix, '');
    use_width := part.pad_width;
    use_year := coalesce(part.year_suffix, false);
    use_sep := coalesce(part.year_sep, '-');
    use_first := coalesce(part.year_first, false);
    if use_year and use_first then
      use_first := false;
    end if;
  end if;

  if p_kind = 'job' then
    for n in
      select number from field_jobs
       where coalesce(nullif(btrim(shop_id), ''), user_id) = p_shop
    loop
      select * into part from job_number_infer(n.number);
      if found
         and part.seq is not null
         and coalesce(part.prefix, '') = use_prefix
         and part.pad_width = use_width
         and coalesce(part.year_suffix, false) = use_year
         and coalesce(part.year_first, false) = use_first
         and ((not use_year and not use_first) or coalesce(part.year_sep, '') = use_sep)
         and part.seq + 1 > nxt then
        nxt := part.seq + 1;
      end if;
    end loop;
  else
    for n in select coalesce(estimate_number, number) as number from projects where user_id = p_shop loop
      select i.prefix, i.pad_width, i.year_suffix, i.year_sep, false as year_first, i.seq
        into part
        from estimate_number_infer(n.number) i;
      if found
         and part.seq is not null
         and coalesce(part.prefix, '') = use_prefix
         and part.pad_width = use_width
         and coalesce(part.year_suffix, false) = use_year
         and coalesce(part.year_first, false) = use_first
         and ((not use_year and not use_first) or coalesce(part.year_sep, '') = use_sep)
         and part.seq + 1 > nxt then
        nxt := part.seq + 1;
      end if;
    end loop;
  end if;

  y_now := extract(year from now())::int;
  begin
    y_now := extract(year from (now() at time zone 'America/New_York'))::int;
  exception when others then
    null;
  end;

  loop
    if use_year or use_first then
      if p_kind = 'job' then
        select exists (
          select 1 from field_jobs f
           where coalesce(nullif(btrim(f.shop_id), ''), f.user_id) = p_shop
             and f.number in (
               select estimate_number_text(use_prefix, use_width, use_year, use_sep, nxt, y.y, use_first)
                 from (
                   select distinct substring(number from char_length(number) - 3)::int as y
                     from field_jobs
                    where coalesce(nullif(btrim(shop_id), ''), user_id) = p_shop
                      and char_length(number) >= 4
                      and substring(number from char_length(number) - 3) ~ '^[0-9]{4}$'
                      and substring(number from char_length(number) - 3)::int between 1990 and 2100
                   union
                   select distinct substring(number from 1 for 4)::int
                     from field_jobs
                    where coalesce(nullif(btrim(shop_id), ''), user_id) = p_shop
                      and char_length(number) >= 4
                      and substring(number from 1 for 4) ~ '^[0-9]{4}$'
                      and substring(number from 1 for 4)::int between 1990 and 2100
                   union
                   select y_now
                 ) y
             )
        ) into hit;
      else
        select exists (
          select 1 from projects p
           where p.user_id = p_shop
             and (
               coalesce(p.estimate_number, p.number) in (
                 select estimate_number_text(use_prefix, use_width, true, use_sep, nxt, y.y, false)
                   from (
                     select distinct substring(coalesce(estimate_number, number) from char_length(coalesce(estimate_number, number)) - 3)::int as y
                       from projects
                      where user_id = p_shop
                        and char_length(coalesce(estimate_number, number)) >= 4
                        and substring(coalesce(estimate_number, number) from char_length(coalesce(estimate_number, number)) - 3) ~ '^[0-9]{4}$'
                        and substring(coalesce(estimate_number, number) from char_length(coalesce(estimate_number, number)) - 3)::int between 1990 and 2100
                     union
                     select y_now
                   ) y
               )
               or p.number in (
                 select estimate_number_text(use_prefix, use_width, true, use_sep, nxt, y.y, false)
                   from (select y_now as y) y
               )
             )
        ) into hit;
      end if;
    else
      if p_kind = 'job' then
        select exists (
          select 1 from field_jobs f
           where coalesce(nullif(btrim(f.shop_id), ''), f.user_id) = p_shop
             and f.number = estimate_number_text(use_prefix, use_width, false, use_sep, nxt, 0, false)
        ) into hit;
      else
        select exists (
          select 1 from projects p
           where p.user_id = p_shop
             and (
               coalesce(p.estimate_number, p.number) = estimate_number_text(use_prefix, use_width, false, use_sep, nxt, 0, false)
               or p.number = estimate_number_text(use_prefix, use_width, false, use_sep, nxt, 0, false)
             )
        ) into hit;
      end if;
    end if;
    exit when not coalesce(hit, false);
    nxt := nxt + 1;
    bumped := bumped + 1;
    exit when bumped > 100000 or nxt > 2147483647;
  end loop;

  insert into estimate_number_formats (
    shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq
  )
  values (p_shop, p_kind, use_prefix, use_width, use_year, use_sep, use_first, nxt)
  on conflict (shop_id, kind) do nothing;
end $$;

create or replace function estimate_number_ensure(p_shop text) returns void
language plpgsql as $$
begin
  perform shop_number_ensure(p_shop, 'estimate');
end $$;

create or replace function job_number_ensure(p_shop text) returns void
language plpgsql as $$
begin
  perform shop_number_ensure(p_shop, 'job');
end $$;

-- A restore can leave this table forced, with rows, and with no _migrations
-- row. Forced row security then hides those rows, because crok.shop_id is
-- unset, and the seed insert fails the policy. The table owner bypasses row
-- security while force is off. This and the FORCE below run in the one
-- migration transaction, so a failure puts force back. A row already stored
-- is not rewritten: the insert uses ON CONFLICT DO NOTHING.
alter table estimate_number_formats no force row level security;

do $$
declare
  r record;
begin
  if to_regclass('public.projects') is not null then
    for r in
      select distinct user_id as shop_id
        from projects
       where btrim(coalesce(user_id, '')) <> ''
    loop
      perform estimate_number_ensure(r.shop_id);
    end loop;
  end if;
  if to_regclass('public.field_jobs') is not null then
    for r in
      select distinct coalesce(nullif(btrim(shop_id), ''), user_id) as shop_id
        from field_jobs
       where btrim(coalesce(coalesce(nullif(btrim(shop_id), ''), user_id), '')) <> ''
    loop
      perform job_number_ensure(r.shop_id);
    end loop;
  end if;
end $$;

create or replace function estimate_number_formats_forward() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.next_seq < old.next_seq then
    raise exception 'The next number can only move forward';
  end if;
  return new;
end $$;

drop trigger if exists estimate_number_formats_forward on estimate_number_formats;
create trigger estimate_number_formats_forward
  before update on estimate_number_formats
  for each row execute function estimate_number_formats_forward();

alter table estimate_number_formats enable row level security;
-- Force is on again before this migration commits.
alter table estimate_number_formats force row level security;

drop policy if exists estimate_number_formats_shop on estimate_number_formats;
create policy estimate_number_formats_shop on estimate_number_formats
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

-- One number string per shop. Existing repeats are left as they are, so this
-- cannot fail a shop that already reused a number. New numbers still skip one
-- that is already on the shop.
do $$
begin
  if to_regclass('public.field_jobs') is null then
    return;
  end if;
  if exists (
    select 1 from field_jobs
     where shop_id is not null
     group by shop_id, number
    having count(*) > 1
  ) then
    raise notice 'Job numbers already repeat inside a shop. A stricter unique index was not added.';
    return;
  end if;
  execute 'create unique index if not exists field_jobs_shop_number_uidx on field_jobs (shop_id, number) where shop_id is not null';
end $$;

do $rls$
declare
  bypass boolean;
begin
  select rolsuper or rolbypassrls into bypass
    from pg_roles
   where rolname = current_user;
  if coalesce(bypass, false) then
    raise notice 'Number format row security is forced, but % still bypasses it (superuser or BYPASSRLS). Production role crok must be neither. No second role is created.', current_user;
  else
    raise notice 'Number format row security is forced for %. No extra role is required.', current_user;
  end if;
end
$rls$;
