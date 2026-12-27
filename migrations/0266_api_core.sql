-- Module API core: per-company switch, API keys, and the call audit.
-- Estimating reads use these rows. No estimate body is copied here.
-- This file creates empty tables. It does not update projects, revisions,
-- sections, lines, or catalog rows, so the accepted-estimate freeze does not run.
-- The key hash is stored. The plaintext is not.
--
-- 0265 is the Estimating company column. 0156 is reserved. 0178 is unused.
-- This file is 0266.
-- Applied once, in basename order, by scripts/migrate.mjs.
-- Down path: migrations/down/0266_api_core.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists shop_module_entitlement (
  shop_id text not null,
  module_id text not null,
  enabled boolean not null,
  changed_by text not null,
  changed_at timestamptz not null default now(),
  primary key (shop_id, module_id)
);

create table if not exists api_key (
  id text primary key,
  shop_id text not null,
  prefix text not null,
  key_hash text not null,
  modules text not null,
  can_write boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);

create unique index if not exists api_key_prefix_uidx on api_key (prefix);
create index if not exists api_key_shop_idx on api_key (shop_id);

create table if not exists api_audit (
  id bigserial primary key,
  shop_id text not null,
  credential_id text not null,
  module_id text not null,
  method text not null,
  path_template text not null,
  status int not null,
  created_at timestamptz not null default now()
);

create index if not exists api_audit_shop_idx on api_audit (shop_id, id);

create or replace function api_audit_freeze() returns trigger
language plpgsql as $$
begin
  raise exception 'api_audit is append-only';
end $$;

drop trigger if exists api_audit_freeze on api_audit;
create trigger api_audit_freeze
  before update or delete on api_audit
  for each row execute function api_audit_freeze();

-- Shop wall. A read without crok.shop_id matches nothing.
-- Key lookup sets crok.install_scope for that one read, then clears it.
alter table shop_module_entitlement enable row level security;
alter table shop_module_entitlement force row level security;
drop policy if exists shop_module_entitlement_shop on shop_module_entitlement;
create policy shop_module_entitlement_shop on shop_module_entitlement
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table api_key enable row level security;
alter table api_key force row level security;
drop policy if exists api_key_shop on api_key;
create policy api_key_shop on api_key
  using (
    shop_id = current_setting('crok.shop_id', true)
    or current_setting('crok.install_scope', true) = 'on'
  )
  with check (shop_id = current_setting('crok.shop_id', true));

alter table api_audit enable row level security;
alter table api_audit force row level security;
drop policy if exists api_audit_shop on api_audit;
create policy api_audit_shop on api_audit
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
