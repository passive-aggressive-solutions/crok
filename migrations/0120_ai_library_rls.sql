-- Shop isolation for the local AI library actually applies to the app role.
-- 0119 enabled row security, but the app connects as crok, which owns these
-- tables, and a table owner bypasses row security unless it is forced.
-- crok is not a superuser and has no CREATEROLE, so this does not create
-- crok_ai. Forcing row security on the owner is the control.
-- A missing crok.shop_id matches nothing (fail closed). The app sets
-- crok.shop_id and crok.user_id with set_config for the statement's transaction.
-- A superuser still bypasses. Production crok must not be one, and must not
-- have BYPASSRLS. That is the only host check.

alter table ai_shop_settings enable row level security;
alter table ai_shop_settings force row level security;
alter table ai_folders enable row level security;
alter table ai_folders force row level security;
alter table ai_person enable row level security;
alter table ai_person force row level security;
alter table ai_ear_grants enable row level security;
alter table ai_ear_grants force row level security;
alter table ai_documents enable row level security;
alter table ai_documents force row level security;
alter table ai_chunks enable row level security;
alter table ai_chunks force row level security;
alter table ai_access enable row level security;
alter table ai_access force row level security;

drop policy if exists ai_shop_settings_shop on ai_shop_settings;
create policy ai_shop_settings_shop on ai_shop_settings
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_folders_shop on ai_folders;
create policy ai_folders_shop on ai_folders
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_person_shop on ai_person;
create policy ai_person_shop on ai_person
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_ear_grants_shop on ai_ear_grants;
create policy ai_ear_grants_shop on ai_ear_grants
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_documents_shop on ai_documents;
create policy ai_documents_shop on ai_documents
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_chunks_shop on ai_chunks;
create policy ai_chunks_shop on ai_chunks
  using (
    shop_id = current_setting('crok.shop_id', true)
    and (acl = 'shop' or owner_user_id = current_setting('crok.user_id', true))
  )
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_access_shop on ai_access;
create policy ai_access_shop on ai_access
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

do $$
declare
  bypass boolean;
begin
  select rolsuper or rolbypassrls into bypass
    from pg_roles
   where rolname = current_user;
  if coalesce(bypass, false) then
    raise notice 'AI library row security is forced, but % still bypasses it (superuser or BYPASSRLS). Production role crok must be neither. No second role is created.', current_user;
  else
    raise notice 'AI library row security is forced for %. No extra role is required.', current_user;
  end if;
end $$;
