-- 0102. Blank terms and letterhead on estimates and jobs already written.
--
-- 0101 belongs to the open deploys change. This file does not edit it.
--
-- An estimate or job that never stored terms, or never stored a logo, picks
-- up that shop's document and letterhead. The shop id is projects.user_id.
-- A pointer already stored on the job is left alone. This includes estimates
-- still open and jobs that are won, purchased, or locked.
--
-- The shop value for terms is print_prefs.terms_id when that document belongs
-- to the shop. Otherwise it is the document the old print page used when the
-- job had none: the default (is_default, then title, then id), or, when the
-- shop has no default, the first document by title. Same for the logo:
-- print_prefs.print_logo_id when that logo belongs to the shop, otherwise the
-- default logo (is_default, then lowest id), otherwise the lowest id logo the
-- shop owns. A shop with no logos stays blank. A document or logo owned by
-- another shop is never used. Shop settings are not written.
--
-- A blank terms id is null or 0. A blank logo id is null or 0. Each field is
-- filled on its own. Rates and valid days are not written.
--
-- Running this again changes nothing. A database with no projects table, or
-- no terms and no logos, is left as it is.
--
-- Preview before deploy. These counts are the rows the updates below will
-- change. After deploy both queries return no rows.
--
-- Terms:
-- select p.user_id as shop_id, count(*)::int as jobs
-- from projects p
-- join lateral (
--   select coalesce(
--     (
--       select t.id
--       from print_prefs s
--       join terms_docs t on t.id = s.terms_id and t.user_id = p.user_id
--       where s.user_id = p.user_id
--         and s.terms_id is not null
--         and s.terms_id <> 0
--       limit 1
--     ),
--     (
--       select t.id
--       from terms_docs t
--       where t.user_id = p.user_id
--       order by t.is_default desc, t.title, t.id
--       limit 1
--     )
--   ) as terms_id
-- ) chosen on chosen.terms_id is not null
-- where (p.terms_id is null or p.terms_id = 0)
-- group by p.user_id
-- order by p.user_id;
--
-- Logos:
-- select p.user_id as shop_id, count(*)::int as jobs
-- from projects p
-- join lateral (
--   select coalesce(
--     (
--       select l.id
--       from print_prefs s
--       join print_logos l on l.id = s.print_logo_id and l.user_id = p.user_id
--       where s.user_id = p.user_id
--         and s.print_logo_id is not null
--         and s.print_logo_id <> 0
--       limit 1
--     ),
--     (
--       select l.id
--       from print_logos l
--       where l.user_id = p.user_id
--       order by l.is_default desc, l.id
--       limit 1
--     )
--   ) as print_logo_id
-- ) chosen on chosen.print_logo_id is not null
-- where (p.print_logo_id is null or p.print_logo_id = 0)
-- group by p.user_id
-- order by p.user_id;

do $$
begin
  if to_regclass('public.projects') is null then
    return;
  end if;

  if to_regclass('public.terms_docs') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'projects' and column_name = 'terms_id'
     )
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'terms_docs' and column_name = 'is_default'
     )
  then
    if to_regclass('public.print_prefs') is not null
       and exists (
         select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'print_prefs' and column_name = 'terms_id'
       )
    then
      update projects p
         set terms_id = chosen.terms_id
        from (
          select p2.id as project_id,
                 coalesce(
                   (
                     select t.id
                     from print_prefs s
                     join terms_docs t on t.id = s.terms_id and t.user_id = p2.user_id
                     where s.user_id = p2.user_id
                       and s.terms_id is not null
                       and s.terms_id <> 0
                     limit 1
                   ),
                   (
                     select t.id
                     from terms_docs t
                     where t.user_id = p2.user_id
                     order by t.is_default desc, t.title, t.id
                     limit 1
                   )
                 ) as terms_id
          from projects p2
          where p2.terms_id is null or p2.terms_id = 0
        ) chosen
       where p.id = chosen.project_id
         and chosen.terms_id is not null
         and (p.terms_id is null or p.terms_id = 0);
    else
      update projects p
         set terms_id = chosen.terms_id
        from (
          select p2.id as project_id,
                 (
                   select t.id
                   from terms_docs t
                   where t.user_id = p2.user_id
                   order by t.is_default desc, t.title, t.id
                   limit 1
                 ) as terms_id
          from projects p2
          where p2.terms_id is null or p2.terms_id = 0
        ) chosen
       where p.id = chosen.project_id
         and chosen.terms_id is not null
         and (p.terms_id is null or p.terms_id = 0);
    end if;
  end if;

  if to_regclass('public.print_logos') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'projects' and column_name = 'print_logo_id'
     )
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'print_logos' and column_name = 'is_default'
     )
  then
    if to_regclass('public.print_prefs') is not null
       and exists (
         select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'print_prefs' and column_name = 'print_logo_id'
       )
    then
      update projects p
         set print_logo_id = chosen.print_logo_id
        from (
          select p2.id as project_id,
                 coalesce(
                   (
                     select l.id
                     from print_prefs s
                     join print_logos l on l.id = s.print_logo_id and l.user_id = p2.user_id
                     where s.user_id = p2.user_id
                       and s.print_logo_id is not null
                       and s.print_logo_id <> 0
                     limit 1
                   ),
                   (
                     select l.id
                     from print_logos l
                     where l.user_id = p2.user_id
                     order by l.is_default desc, l.id
                     limit 1
                   )
                 ) as print_logo_id
          from projects p2
          where p2.print_logo_id is null or p2.print_logo_id = 0
        ) chosen
       where p.id = chosen.project_id
         and chosen.print_logo_id is not null
         and (p.print_logo_id is null or p.print_logo_id = 0);
    else
      update projects p
         set print_logo_id = chosen.print_logo_id
        from (
          select p2.id as project_id,
                 (
                   select l.id
                   from print_logos l
                   where l.user_id = p2.user_id
                   order by l.is_default desc, l.id
                   limit 1
                 ) as print_logo_id
          from projects p2
          where p2.print_logo_id is null or p2.print_logo_id = 0
        ) chosen
       where p.id = chosen.project_id
         and chosen.print_logo_id is not null
         and (p.print_logo_id is null or p.print_logo_id = 0);
    end if;
  end if;
end $$;
