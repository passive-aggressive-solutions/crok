-- 0100. One code per shop and tab.
--
-- A blank code used to be saved as LAB-001, which is already Journeyman on
-- the Labor tab. The line then picked Journeyman's rate. Later duplicates
-- get a new code. The earliest row keeps the code it has. Blank codes stay
-- blank until the next save, which fills the next free code.

do $$
declare
  r record;
  prefix text;
  n int;
  candidate text;
begin
  if to_regclass('public.tab_items') is null then
    return;
  end if;

  for r in
    select id, user_id, section
    from (
      select id, user_id, section,
             row_number() over (
               partition by user_id, section, upper(btrim(code))
               order by id
             ) as rn
      from tab_items
      where btrim(coalesce(code, '')) <> ''
    ) d
    where rn > 1
    order by id
  loop
    prefix := upper(left(regexp_replace(r.section, '[^A-Za-z]', '', 'g'), 3));
    if coalesce(prefix, '') = '' then
      prefix := 'ITM';
    end if;
    n := 1;
    loop
      candidate := prefix || '-' || lpad(n::text, 3, '0');
      exit when not exists (
        select 1 from tab_items t
        where t.user_id = r.user_id
          and t.section = r.section
          and upper(btrim(t.code)) = candidate
      );
      n := n + 1;
      if n > 99999 then
        candidate := prefix || '-' || r.id::text;
        exit;
      end if;
    end loop;
    update tab_items set code = candidate where id = r.id;
  end loop;

  create unique index if not exists tab_items_shop_section_code_idx
    on tab_items (user_id, section, upper(btrim(code)))
    where btrim(coalesce(code, '')) <> '';
end $$;
