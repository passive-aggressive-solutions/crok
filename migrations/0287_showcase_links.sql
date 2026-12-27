-- Expiring read-only per-company showcase links (/showcase/<token>).
-- Additive only: three new install-wide tables. No existing table or row changes.
-- showcase_links holds only the SHA-256 of each token (never the raw token), the target shop_id,
-- who created the link, when it expires (always set), and when it was revoked.
-- showcase_sessions maps each throwaway guest user_id to its showcase link and single shop_id.
-- showcase_visits logs entry attempts with a truncated IP hash and user agent.
-- Row security is forced with an install policy (crok.install_scope = 'on').
--
-- Down path: migrations/down/0287_showcase_links.sql.
-- Low risk: new tables only; nothing reads them until showcase links are used.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists showcase_links (
  id bigserial primary key,
  token_hash text not null unique,
  shop_id text not null,
  label text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  constraint showcase_links_shop_id_check check (length(trim(shop_id)) > 0),
  constraint showcase_links_hash_check check (token_hash ~ '^[0-9a-f]{64}$')
);

create index if not exists showcase_links_shop_created_idx on showcase_links (shop_id, created_at desc);

create table if not exists showcase_sessions (
  id bigserial primary key,
  link_id bigint not null references showcase_links (id) on delete cascade,
  user_id text not null unique,
  shop_id text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint showcase_sessions_shop_id_check check (length(trim(shop_id)) > 0)
);

create index if not exists showcase_sessions_link_idx on showcase_sessions (link_id);
create index if not exists showcase_sessions_expires_idx on showcase_sessions (expires_at);

create table if not exists showcase_visits (
  id bigserial primary key,
  link_id bigint references showcase_links (id) on delete cascade,
  at timestamptz not null default now(),
  outcome text not null,
  ip_hash text not null default '',
  user_agent text not null default '',
  constraint showcase_visits_outcome_check check (outcome in ('ok', 'expired', 'revoked', 'unknown', 'rate_limited'))
);

create index if not exists showcase_visits_link_at_idx on showcase_visits (link_id, at desc);
create index if not exists showcase_visits_at_idx on showcase_visits (at desc);

alter table showcase_links enable row level security;
alter table showcase_links force row level security;
drop policy if exists showcase_links_install on showcase_links;
create policy showcase_links_install on showcase_links
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table showcase_sessions enable row level security;
alter table showcase_sessions force row level security;
drop policy if exists showcase_sessions_install on showcase_sessions;
create policy showcase_sessions_install on showcase_sessions
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table showcase_visits enable row level security;
alter table showcase_visits force row level security;
drop policy if exists showcase_visits_install on showcase_visits;
create policy showcase_visits_install on showcase_visits
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
