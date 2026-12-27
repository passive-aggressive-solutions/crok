-- Shop isolation for local AI chat, and a tighter document shop check.
-- 0107 gave ai_threads, ai_messages, ai_audit, ai_models, and ai_caps a
-- shop_id and no row security. The app connects as crok, which owns these
-- tables, and a table owner bypasses row security unless it is forced.
-- A missing crok.shop_id matches nothing (fail closed). The app sets
-- crok.shop_id and crok.user_id with set_config for each chat statement.
-- This does not create a role. A superuser or BYPASSRLS still bypasses.
-- Production crok must be neither.
--
-- documents_require_shop (0121) filled a blank shop_id and kept any other
-- value. An insert must now name the shop resolved from the person, job, or
-- project, or a shop that exists when none of those resolve. An update that
-- changes shop_id is rejected. There is no admin move. A legacy blank row
-- can still change its other columns.

create or replace function documents_require_shop() returns trigger
language plpgsql as $$
declare
  resolved text;
  given text;
begin
  if tg_op = 'UPDATE' then
    if new.shop_id is distinct from old.shop_id then
      raise exception 'A document shop cannot be changed';
    end if;
    return new;
  end if;

  if tg_op <> 'INSERT' then
    return new;
  end if;

  given := btrim(coalesce(new.shop_id, ''));
  resolved := btrim(coalesce(documents_resolve_shop(new.user_id, new.employee_id, new.project_id), ''));
  if given = '' then
    if resolved = '' then
      raise exception 'A document needs a shop';
    end if;
    new.shop_id := resolved;
    return new;
  end if;

  if resolved <> '' and given is distinct from resolved then
    raise exception 'A document shop does not match its job';
  end if;
  if not documents_shop_known(given) then
    raise exception 'A document shop does not exist';
  end if;
  new.shop_id := given;
  return new;
end $$;

do $rls$
declare
  bypass boolean;
begin
  if to_regclass('public.ai_threads') is null
     or to_regclass('public.ai_messages') is null
     or to_regclass('public.ai_audit') is null
     or to_regclass('public.ai_models') is null
     or to_regclass('public.ai_caps') is null then
    raise notice 'AI chat tables are not all present; shop policies were not added.';
    return;
  end if;

  execute 'alter table ai_threads enable row level security';
  execute 'alter table ai_threads force row level security';
  execute 'alter table ai_messages enable row level security';
  execute 'alter table ai_messages force row level security';
  execute 'alter table ai_audit enable row level security';
  execute 'alter table ai_audit force row level security';
  execute 'alter table ai_models enable row level security';
  execute 'alter table ai_models force row level security';
  execute 'alter table ai_caps enable row level security';
  execute 'alter table ai_caps force row level security';

  execute 'drop policy if exists ai_threads_shop on ai_threads';
  execute $p$create policy ai_threads_shop on ai_threads
    using (shop_id = current_setting('crok.shop_id', true))
    with check (shop_id = current_setting('crok.shop_id', true))$p$;

  execute 'drop policy if exists ai_messages_shop on ai_messages';
  execute $p$create policy ai_messages_shop on ai_messages
    using (shop_id = current_setting('crok.shop_id', true))
    with check (shop_id = current_setting('crok.shop_id', true))$p$;

  execute 'drop policy if exists ai_audit_shop on ai_audit';
  execute $p$create policy ai_audit_shop on ai_audit
    using (shop_id = current_setting('crok.shop_id', true))
    with check (shop_id = current_setting('crok.shop_id', true))$p$;

  execute 'drop policy if exists ai_models_shop on ai_models';
  execute $p$create policy ai_models_shop on ai_models
    using (shop_id = current_setting('crok.shop_id', true))
    with check (shop_id = current_setting('crok.shop_id', true))$p$;

  execute 'drop policy if exists ai_caps_shop on ai_caps';
  execute $p$create policy ai_caps_shop on ai_caps
    using (shop_id = current_setting('crok.shop_id', true))
    with check (shop_id = current_setting('crok.shop_id', true))$p$;

  select rolsuper or rolbypassrls into bypass
    from pg_roles
   where rolname = current_user;
  if coalesce(bypass, false) then
    raise notice 'AI chat row security is forced, but % still bypasses it (superuser or BYPASSRLS). Production role crok must be neither. No second role is created.', current_user;
  else
    raise notice 'AI chat row security is forced for %. No extra role is required.', current_user;
  end if;
end
$rls$;
