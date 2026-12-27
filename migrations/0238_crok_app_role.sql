-- App login. The service and the worker use crok_app. Migrations stay on the
-- owner role. crok_app is not a member of crok, crok_backup, or crok_restore,
-- and it does not own tables. It cannot ALTER TABLE or turn row security off.
--
-- CREATE ROLE cannot run inside a transaction on PostgreSQL, and crok has no
-- CREATEROLE. The statements between the markers are applied by themselves,
-- and only when the role is missing. A role that already exists keeps its
-- LOGIN bit and its password. This file does not set a password.
-- The role is created NOLOGIN. The installer sets LOGIN after the password
-- is stored in the app URL file.
--
-- Sequence grants include UPDATE because nextval needs it. TRUNCATE is not
-- granted. Default privileges are global for the migration role and for crok
-- when that role exists, so a later schema such as graphile_worker is covered.
-- Schema crok_private is not granted.
-- FORCE ROW LEVEL SECURITY is applied only in public, and only on a table
-- that already has a policy. graphile_worker enables row security with no
-- policies so the table owner can write. Forcing that denies every role,
-- including the owner. This file does not force those tables. When the job
-- queue already exists, crok_app gets a policy of its own and any mistaken
-- force is turned off. The migrate runner repeats that repair after graphile
-- creates the schema.
-- 0156 is reserved. 0178 is unused. 0237 is the working contract form. This is 0238.

-- crok-migrate: role-preamble
CREATE ROLE crok_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT NOREPLICATION;
-- crok-migrate: end-role-preamble

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $crok_app_role$
declare
  bad boolean;
begin
  if not exists (select 1 from pg_roles where rolname = 'crok_app') then
    raise exception 'crok_app does not exist. Create it as postgres before migrate when this connection cannot CREATE ROLE.';
  end if;

  select rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolinherit
    into bad
    from pg_roles
   where rolname = 'crok_app';
  if coalesce(bad, true) then
    raise exception 'crok_app must be NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, and NOINHERIT';
  end if;

  -- A membership would let crok_app SET ROLE and pass the owner boundary.
  -- Skip when there is no membership so a role that cannot administer crok
  -- still applies the grants.
  if exists (
    select 1
      from pg_auth_members m
      join pg_roles granted on granted.oid = m.roleid
      join pg_roles member on member.oid = m.member
     where member.rolname = 'crok_app'
       and granted.rolname in ('crok', 'crok_backup', 'crok_restore')
  ) or exists (
    select 1
      from pg_auth_members m
      join pg_roles granted on granted.oid = m.roleid
      join pg_roles member on member.oid = m.member
     where granted.rolname = 'crok_app'
       and member.rolname in ('crok', 'crok_backup', 'crok_restore')
  ) then
    raise exception 'crok_app must not be a member of crok, crok_backup, or crok_restore, and they must not be members of crok_app';
  end if;
end
$crok_app_role$;

do $crok_app_connect$
begin
  execute format('grant connect on database %I to crok_app', current_database());
end
$crok_app_connect$;

do $crok_app_grants$
declare
  who name;
  schema_name name;
  rel record;
  actor_is_super boolean;
begin
  select coalesce(rolsuper, false) into actor_is_super from pg_roles where rolname = current_user;

  for who in
    select distinct rolname
      from pg_roles
     where rolname = current_user
        or rolname = 'crok'
  loop
    execute format(
      'alter default privileges for role %I grant select, insert, update, delete on tables to crok_app',
      who
    );
    execute format(
      'alter default privileges for role %I grant usage, select, update on sequences to crok_app',
      who
    );
  end loop;

  if exists (select 1 from pg_namespace where nspname = 'public') then
    execute 'revoke create on schema public from public';
    execute 'revoke create on schema public from crok_app';
  end if;

  for schema_name in
    select n.nspname
      from pg_namespace n
      join pg_roles owner on owner.oid = n.nspowner
      join pg_database d on d.datname = current_database()
      join pg_roles dbowner on dbowner.oid = d.datdba
     where n.nspname <> 'information_schema'
       and n.nspname !~ '^pg_'
       and n.nspname <> 'crok_private'
       and (
         owner.rolname = current_user
         or owner.rolname = 'crok'
         or actor_is_super
         or (owner.rolname = 'pg_database_owner' and (dbowner.rolname in (current_user, 'crok') or actor_is_super))
       )
     order by 1
  loop
    execute format('grant usage on schema %I to crok_app', schema_name);
    execute format('revoke create on schema %I from crok_app', schema_name);
    for rel in
      select c.relname, c.relkind
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = schema_name
         and c.relkind in ('r', 'p', 'v', 'm', 'S')
         and (
           c.relowner = (select oid from pg_roles where rolname = current_user)
           or c.relowner = (select oid from pg_roles where rolname = 'crok')
           or actor_is_super
         )
         and not exists (
           select 1
             from pg_depend d
            where d.classid = 'pg_class'::regclass
              and d.objid = c.oid
              and d.deptype = 'e'
         )
    loop
      if rel.relkind = 'S' then
        execute format('grant usage, select, update on sequence %I.%I to crok_app', schema_name, rel.relname);
      elsif rel.relkind = 'm' then
        execute format('grant select on table %I.%I to crok_app', schema_name, rel.relname);
      else
        execute format('grant select, insert, update, delete on table %I.%I to crok_app', schema_name, rel.relname);
      end if;
    end loop;
  end loop;

  -- App tables only. A policy is required. A table with row security and no
  -- policy (the job queue) must stay unforced so its owner can still write.
  for rel in
    select n.nspname, c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where c.relrowsecurity
       and not c.relforcerowsecurity
       and c.relkind in ('r', 'p')
       and n.nspname = 'public'
       and exists (select 1 from pg_policy pol where pol.polrelid = c.oid)
       and (
         c.relowner = (select oid from pg_roles where rolname = current_user)
         or c.relowner = (select oid from pg_roles where rolname = 'crok')
         or actor_is_super
       )
  loop
    execute format('alter table %I.%I force row level security', rel.nspname, rel.relname);
  end loop;
end
$crok_app_grants$;

-- Job queue: do not force row security. Let crok_app write. The owner keeps
-- bypassing row security because force stays off.
do $crok_app_job_queue$
declare
  rel record;
begin
  if to_regnamespace('graphile_worker') is null then
    return;
  end if;
  for rel in
    select c.relname, c.relkind, c.relforcerowsecurity
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'graphile_worker'
       and c.relkind in ('r', 'p', 'S')
  loop
    if rel.relkind = 'S' then
      execute format('grant usage, select, update on sequence graphile_worker.%I to crok_app', rel.relname);
    else
      if rel.relforcerowsecurity then
        execute format('alter table graphile_worker.%I no force row level security', rel.relname);
      end if;
      execute format('grant select, insert, update, delete on table graphile_worker.%I to crok_app', rel.relname);
      if not exists (
        select 1
          from pg_policy p
          join pg_class c on c.oid = p.polrelid
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'graphile_worker'
           and c.relname = rel.relname
           and p.polname = 'crok_app_dml'
      ) and exists (
        select 1
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'graphile_worker'
           and c.relname = rel.relname
           and c.relrowsecurity
      ) then
        execute format(
          'create policy crok_app_dml on graphile_worker.%I to crok_app using (true) with check (true)',
          rel.relname
        );
      end if;
    end if;
  end loop;
end
$crok_app_job_queue$;
