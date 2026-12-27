-- Dependency notices and per-shop module maintenance.
-- Additive. 0156 is reserved. 0178 is unused. 0207 is list tabs. This is 0208.
-- Health probes are not stored. A row here is either a maintenance switch
-- or the last outage notice sent to a shop, so a flap does not repeat.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists module_offline (
  shop_id text not null,
  module_id text not null,
  offline boolean not null default false,
  note text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (shop_id, module_id),
  constraint module_offline_note_len check (char_length(note) <= 200)
);

create table if not exists module_offline_audit (
  id bigserial primary key,
  shop_id text not null,
  module_id text not null,
  offline boolean not null,
  note text not null default '',
  actor_id text not null default '',
  created_at timestamptz not null default now(),
  constraint module_offline_audit_note_len check (char_length(note) <= 200)
);

create index if not exists module_offline_audit_shop_idx
  on module_offline_audit (shop_id, created_at desc);

create table if not exists dependency_notice (
  shop_id text not null,
  dependency_id text not null,
  outage boolean not null,
  notified_at timestamptz not null default now(),
  primary key (shop_id, dependency_id)
);
