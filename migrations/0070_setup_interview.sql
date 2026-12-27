-- Installer phase 4: one-time setup interview (browser wizard behind a CLI-minted token).
-- Singleton crok_setup holds company name and completion. crok_setup_token stores only the
-- SHA-256 of the printed token (never the raw token). Additive and idempotent.

create table if not exists crok_setup (
  id integer primary key default 1 check (id = 1),
  company_name text not null default '',
  owner_user_id text not null default '',
  mail_skipped boolean not null default false,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into crok_setup (id) values (1) on conflict (id) do nothing;

create table if not exists crok_setup_token (
  token_hash text primary key,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists crok_setup_token_live_idx
  on crok_setup_token (expires_at)
  where used_at is null;
