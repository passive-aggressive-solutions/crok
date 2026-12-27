-- Per-user flags. The first flag is developer.
-- This does not alter Better Auth's "user" table.
-- 0156 is reserved. 0178 is unused. 0230 is estimate builder shells. This is 0231.
--
-- Seeded once: the developer address shipped with this file (DEVELOPER_EMAILS
-- on the day it landed) and every active employee whose role is developer.
-- A later crok developers seed is how a real address is added. Re-applying
-- this file does not turn a revoked flag back on.
--
-- Down path: migrations/down/0231_user_flags.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists user_flags (
  user_id text not null,
  flag text not null,
  enabled boolean not null default true,
  granted_by text,
  granted_at timestamptz not null default now(),
  revoked_by text,
  revoked_at timestamptz,
  note text not null default '',
  primary key (user_id, flag),
  constraint user_flags_flag_check check (flag in ('developer'))
);

create index if not exists user_flags_enabled_idx on user_flags (flag, enabled);

insert into user_flags (user_id, flag, enabled, granted_by, granted_at, note)
select u.id, 'developer', true, 'migration', now(), 'seeded from developer email'
  from "user" u
 where lower(btrim(u.email)) in ('dev@example.com')
on conflict (user_id, flag) do nothing;

insert into user_flags (user_id, flag, enabled, granted_by, granted_at, note)
select distinct ids.user_id, 'developer', true, 'migration', now(), 'seeded from developer role'
  from (
    select e.user_id
      from employees e
     where e.active is true
       and lower(btrim(e.role)) = 'developer'
       and coalesce(btrim(e.user_id), '') <> ''
    union
    select u.id
      from employees e
      join "user" u on lower(btrim(u.email)) = lower(btrim(e.email))
     where e.active is true
       and lower(btrim(e.role)) = 'developer'
       and coalesce(btrim(e.email), '') <> ''
  ) ids
 where coalesce(btrim(ids.user_id), '') <> ''
on conflict (user_id, flag) do nothing;
