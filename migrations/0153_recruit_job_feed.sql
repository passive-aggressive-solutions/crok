-- 0153. Public US job feed for the careers site.
-- Boards are install-wide and managed by an Owner or Admin.
-- Listings store a short plain summary and the original apply URL.
-- Full descriptions are not stored. Additive and idempotent.
-- The seed rows are public ATS board slugs (reviewed 2026-10-28). No secrets.

create table if not exists recruit_feed_board (
  id serial primary key,
  source text not null,
  board_token text not null default '',
  employer_name text not null,
  enabled boolean not null default true,
  last_fetch_at timestamptz,
  last_status text not null default '',
  last_error text not null default '',
  last_fetched integer not null default 0,
  last_upserted integer not null default 0,
  last_expired integer not null default 0,
  last_duration_ms integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, board_token)
);

create table if not exists recruit_feed_listing (
  id serial primary key,
  board_id integer not null references recruit_feed_board (id) on delete cascade,
  source text not null,
  external_id text not null,
  title text not null,
  employer text not null,
  city text not null default '',
  state text not null default '',
  remote boolean not null default false,
  workplace text not null default 'onsite',
  posted_at timestamptz,
  summary text not null default '',
  category text not null default '',
  pay_min numeric(12, 2),
  pay_max numeric(12, 2),
  pay_unit text not null default '',
  apply_url text not null,
  dedupe_key text not null,
  listed boolean not null default true,
  expired_at timestamptz,
  expire_reason text not null default '',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_id)
);

create table if not exists recruit_feed_run (
  id serial primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  boards integer not null default 0,
  ok integer not null default 0,
  failed integer not null default 0,
  skipped integer not null default 0,
  fetched integer not null default 0,
  upserted integer not null default 0,
  expired integer not null default 0,
  duration_ms integer not null default 0
);

create index if not exists recruit_feed_listing_public_idx
  on recruit_feed_listing (state, posted_at desc nulls last, id desc)
  where listed = true and expired_at is null;

create index if not exists recruit_feed_listing_board_idx
  on recruit_feed_listing (board_id, external_id);

create index if not exists recruit_feed_listing_dedupe_idx
  on recruit_feed_listing (dedupe_key)
  where expired_at is null;

do $$ begin
  alter table recruit_feed_board
    add constraint recruit_feed_board_source_chk
    check (source in ('greenhouse', 'lever', 'ashby', 'usajobs', 'schema_org', 'nlx'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table recruit_feed_board
    add constraint recruit_feed_board_status_chk
    check (last_status in ('', 'ok', 'error', 'skipped'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table recruit_feed_listing
    add constraint recruit_feed_listing_workplace_chk
    check (workplace in ('onsite', 'hybrid', 'remote'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table recruit_feed_listing
    add constraint recruit_feed_listing_pay_unit_chk
    check (pay_unit in ('', 'hour', 'week', 'month', 'year'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table recruit_feed_listing
    add constraint recruit_feed_listing_expire_chk
    check (expire_reason in ('', 'missing', 'age', 'duplicate'));
exception when duplicate_object then null;
end $$;

insert into recruit_feed_board (source, board_token, employer_name, enabled) values
  ('greenhouse', 'stripe', 'Stripe', true),
  ('greenhouse', 'cloudflare', 'Cloudflare', true),
  ('greenhouse', 'gitlab', 'GitLab', true),
  ('greenhouse', 'discord', 'Discord', true),
  ('greenhouse', 'databricks', 'Databricks', true),
  ('greenhouse', 'mongodb', 'MongoDB', true),
  ('greenhouse', 'elastic', 'Elastic', true),
  ('greenhouse', 'figma', 'Figma', true),
  ('greenhouse', 'reddit', 'Reddit', true),
  ('greenhouse', 'dropbox', 'Dropbox', true),
  ('greenhouse', 'pinterest', 'Pinterest', true),
  ('greenhouse', 'coinbase', 'Coinbase', true),
  ('greenhouse', 'airtable', 'Airtable', true),
  ('greenhouse', 'brex', 'Brex', true),
  ('greenhouse', 'affirm', 'Affirm', true),
  ('greenhouse', 'robinhood', 'Robinhood', true),
  ('greenhouse', 'scaleai', 'Scale AI', true),
  ('greenhouse', 'instacart', 'Instacart', true),
  ('lever', 'spotify', 'Spotify', true),
  ('lever', 'palantir', 'Palantir', true),
  ('ashby', 'linear', 'Linear', true),
  ('ashby', 'ramp', 'Ramp', true),
  ('ashby', 'notion', 'Notion', true),
  ('ashby', 'openai', 'OpenAI', true),
  ('ashby', 'vercel', 'Vercel', true),
  ('ashby', 'cursor', 'Cursor', true),
  ('ashby', 'ashby', 'Ashby', true),
  ('usajobs', '', 'United States federal government', true)
on conflict (source, board_token) do nothing;
