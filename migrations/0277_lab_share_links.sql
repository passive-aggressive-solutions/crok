-- Expiring read-only share links for the Northline v2 lab site (/share/lab/<token>).
-- Additive only: two new install-wide tables. No existing table or row changes.
-- lab_share_links holds only the SHA-256 of each token (never the token), who made the link,
-- when it expires (always set) and when it was revoked. lab_share_visits is the visit log.
-- Row security is forced with an install policy (crok.install_scope = 'on'), like pipeline_live_events.
--
-- Down path: migrations/down/0277_lab_share_links.sql. crok migrate does not run it.
-- Low risk: new tables only; nothing reads them until the share route is used.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists lab_share_links (
  id bigserial primary key,
  token_hash text not null unique,
  variant text not null default 'concept',
  label text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  constraint lab_share_links_variant_check check (variant = 'concept'),
  constraint lab_share_links_hash_check check (token_hash ~ '^[0-9a-f]{64}$')
);

create table if not exists lab_share_visits (
  id bigserial primary key,
  link_id bigint references lab_share_links (id) on delete cascade,
  at timestamptz not null default now(),
  outcome text not null,
  path text not null default '',
  ip text not null default '',
  user_agent text not null default '',
  constraint lab_share_visits_outcome_check check (outcome in ('ok', 'expired', 'revoked', 'unknown', 'bad_path'))
);

create index if not exists lab_share_visits_link_at_idx on lab_share_visits (link_id, at desc);
create index if not exists lab_share_visits_at_idx on lab_share_visits (at desc);

alter table lab_share_links enable row level security;
alter table lab_share_links force row level security;
drop policy if exists lab_share_links_install on lab_share_links;
create policy lab_share_links_install on lab_share_links
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table lab_share_visits enable row level security;
alter table lab_share_visits force row level security;
drop policy if exists lab_share_visits_install on lab_share_visits;
create policy lab_share_visits_install on lab_share_visits
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
