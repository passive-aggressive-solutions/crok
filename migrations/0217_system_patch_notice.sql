-- One install-wide patch notice. The CLI and Owner/Admin settings turn it on
-- with an expiry so a failed deploy cannot leave the banner up.
-- Reads treat a past expiry as off. Nothing here revokes a session.
-- 0156 is reserved. 0178 is unused. 0216 is test shops. This is 0217.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists system_patch_notice (
  id int primary key check (id = 1),
  enabled boolean not null default false,
  expires_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

insert into system_patch_notice (id, enabled)
values (1, false)
on conflict (id) do nothing;
