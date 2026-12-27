-- 0098. Shop settings stay off estimates that are already written.
--
-- Opening an estimate used to paint terms and a logo on top of the stored
-- row. That paint is gone. An estimate keeps the terms and logo stored on it.
--
-- Where those are empty, use the choice saved on the person who wrote the
-- estimate. Those are the per-person rows migration 0095 left in place. If
-- that person has none, use the shop owner's own row. The shop's current
-- settings are not used. Another migration may add shop terms such as
-- "Standard Terms (sample)" and shop print settings; those must not land on
-- an old estimate, whether that migration has already run or not.
--
-- A copy of that person's document is used when the shop already has one.
-- Otherwise one copy is added so the estimate can still show it. The shop's
-- chosen default is not changed.
--
-- If neither person had a choice, the estimate stays empty and prints with
-- no terms and no logo. A terms id, logo id, or valid-days number already
-- stored is left alone. Running this again changes nothing.

do $$
declare
  has_terms boolean;
  has_logo boolean;
  has_created boolean;
  has_prefs boolean;
  has_employees boolean;
  has_terms_docs boolean;
  has_logos boolean;
begin
  if to_regclass('public.projects') is null then
    return;
  end if;

  if to_regclass('public.terms_docs') is not null then
    execute 'alter table terms_docs add column if not exists copied_from int';
  end if;
  if to_regclass('public.print_logos') is not null then
    execute 'alter table print_logos add column if not exists data bytea';
    execute 'alter table print_logos add column if not exists copied_from int';
    execute 'alter table print_logos add column if not exists created_at timestamptz not null default now()';
  end if;

  has_terms := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'terms_id'
  );
  has_logo := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'print_logo_id'
  );
  has_created := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'created_by'
  );
  has_prefs := to_regclass('public.print_prefs') is not null;
  has_employees := to_regclass('public.employees') is not null;
  has_terms_docs := to_regclass('public.terms_docs') is not null;
  has_logos := to_regclass('public.print_logos') is not null;

  if not has_terms and not has_logo then
    return;
  end if;

  execute 'drop table if exists _crok_0098_fill';
  execute $q$
    create temp table _crok_0098_fill (
      project_id int primary key,
      shop_id text not null,
      terms_src int,
      logo_src int,
      terms_id int,
      logo_id int
    )
  $q$;

  if has_terms and has_logo then
    execute $q$
      insert into _crok_0098_fill (project_id, shop_id)
      select id, user_id from projects
      where terms_id is null or print_logo_id is null
    $q$;
  elsif has_terms then
    execute $q$
      insert into _crok_0098_fill (project_id, shop_id)
      select id, user_id from projects
      where terms_id is null
    $q$;
  else
    execute $q$
      insert into _crok_0098_fill (project_id, shop_id)
      select id, user_id from projects
      where print_logo_id is null
    $q$;
  end if;

  -- The person who wrote the estimate, when their own row is not the shop row.
  if has_created and has_prefs and has_terms and has_terms_docs then
    execute $q$
      update _crok_0098_fill f
         set terms_src = src.id
        from projects p
        join print_prefs pp on pp.user_id = btrim(p.created_by)
        join terms_docs src on src.id = pp.terms_id and src.user_id = pp.user_id
       where f.project_id = p.id
         and p.terms_id is null
         and p.created_by is not null
         and btrim(p.created_by) <> ''
         and pp.user_id <> p.user_id
    $q$;
  end if;

  if has_created and has_prefs and has_logo and has_logos then
    execute $q$
      update _crok_0098_fill f
         set logo_src = src.id
        from projects p
        join print_prefs pp on pp.user_id = btrim(p.created_by)
        join print_logos src on src.id = pp.print_logo_id and src.user_id = pp.user_id
       where f.project_id = p.id
         and p.print_logo_id is null
         and p.created_by is not null
         and btrim(p.created_by) <> ''
         and pp.user_id <> p.user_id
    $q$;
  end if;

  -- Otherwise the shop owner, again only from a row that is not the shop's.
  if has_employees and has_prefs and has_terms and has_terms_docs then
    execute $q$
      update _crok_0098_fill f
         set terms_src = picked.id
        from (
          select distinct on (p.id) p.id as project_id, src.id
          from projects p
          join employees e
            on e.shop_id = p.user_id
           and lower(btrim(coalesce(e.role, ''))) = 'owner'
           and e.user_id is not null
           and e.user_id <> p.user_id
          join print_prefs pp on pp.user_id = e.user_id
          join terms_docs src on src.id = pp.terms_id and src.user_id = pp.user_id
          where p.terms_id is null
          order by p.id, e.id
        ) picked
       where f.project_id = picked.project_id
         and f.terms_src is null
    $q$;
  end if;

  if has_employees and has_prefs and has_logo and has_logos then
    execute $q$
      update _crok_0098_fill f
         set logo_src = picked.id
        from (
          select distinct on (p.id) p.id as project_id, src.id
          from projects p
          join employees e
            on e.shop_id = p.user_id
           and lower(btrim(coalesce(e.role, ''))) = 'owner'
           and e.user_id is not null
           and e.user_id <> p.user_id
          join print_prefs pp on pp.user_id = e.user_id
          join print_logos src on src.id = pp.print_logo_id and src.user_id = pp.user_id
          where p.print_logo_id is null
          order by p.id, e.id
        ) picked
       where f.project_id = picked.project_id
         and f.logo_src is null
    $q$;
  end if;

  if has_terms and has_terms_docs then
    execute $q$
      update _crok_0098_fill f
         set terms_id = copy.id
        from (
          select distinct on (f2.project_id) f2.project_id, t.id
          from _crok_0098_fill f2
          join terms_docs t
            on t.user_id = f2.shop_id
           and t.copied_from = f2.terms_src
          where f2.terms_src is not null
          order by f2.project_id, t.id
        ) copy
       where f.project_id = copy.project_id
    $q$;

    execute $q$
      insert into terms_docs (user_id, title, body, is_default, updated_at, copied_from)
      select distinct on (f.shop_id, src.id)
             f.shop_id, src.title, src.body, false, src.updated_at, src.id
        from _crok_0098_fill f
        join terms_docs src on src.id = f.terms_src
       where f.terms_src is not null
         and f.terms_id is null
         and not exists (
           select 1 from terms_docs already
            where already.user_id = f.shop_id
              and already.copied_from = src.id
         )
       order by f.shop_id, src.id
    $q$;

    execute $q$
      update _crok_0098_fill f
         set terms_id = copy.id
        from (
          select distinct on (f2.project_id) f2.project_id, t.id
          from _crok_0098_fill f2
          join terms_docs t
            on t.user_id = f2.shop_id
           and t.copied_from = f2.terms_src
          where f2.terms_src is not null
            and f2.terms_id is null
          order by f2.project_id, t.id
        ) copy
       where f.project_id = copy.project_id
         and f.terms_id is null
    $q$;

    execute $q$
      update projects p
         set terms_id = f.terms_id
        from _crok_0098_fill f
       where p.id = f.project_id
         and p.terms_id is null
         and f.terms_id is not null
    $q$;
  end if;

  if has_logo and has_logos then
    execute $q$
      update _crok_0098_fill f
         set logo_id = copy.id
        from (
          select distinct on (f2.project_id) f2.project_id, l.id
          from _crok_0098_fill f2
          join print_logos l
            on l.user_id = f2.shop_id
           and l.copied_from = f2.logo_src
          where f2.logo_src is not null
          order by f2.project_id, l.id
        ) copy
       where f.project_id = copy.project_id
    $q$;

    execute $q$
      insert into print_logos (
        user_id, name, content_type, public_path, storage_key, is_default, created_at, data, copied_from
      )
      select distinct on (f.shop_id, src.id)
             f.shop_id, src.name, src.content_type, src.public_path, src.storage_key,
             false, coalesce(src.created_at, now()), src.data, src.id
        from _crok_0098_fill f
        join print_logos src on src.id = f.logo_src
       where f.logo_src is not null
         and f.logo_id is null
         and not exists (
           select 1 from print_logos already
            where already.user_id = f.shop_id
              and already.copied_from = src.id
         )
       order by f.shop_id, src.id
    $q$;

    execute $q$
      update _crok_0098_fill f
         set logo_id = copy.id
        from (
          select distinct on (f2.project_id) f2.project_id, l.id
          from _crok_0098_fill f2
          join print_logos l
            on l.user_id = f2.shop_id
           and l.copied_from = f2.logo_src
          where f2.logo_src is not null
            and f2.logo_id is null
          order by f2.project_id, l.id
        ) copy
       where f.project_id = copy.project_id
         and f.logo_id is null
    $q$;

    execute $q$
      update projects p
         set print_logo_id = f.logo_id
        from _crok_0098_fill f
       where p.id = f.project_id
         and p.print_logo_id is null
         and f.logo_id is not null
    $q$;
  end if;

  execute 'drop table if exists _crok_0098_fill';
end $$;
