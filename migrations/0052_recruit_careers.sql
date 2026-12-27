-- Recruit, phase 3: public careers site (careers.crok.us.com).
-- Per-company careers page settings, per-job "show pay" opt-in, applications waiting for the
-- applicant's email confirmation, and a rate-limit log. Additive and idempotent.
-- Applied once by scripts/migrate.mjs.

create table if not exists recruit_careers_site (
  shop_id text primary key,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  company_name text not null default '',
  website text not null default '',
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table recruit_job add column if not exists show_pay boolean not null default false;

-- Applications from the public site sit here (resume encrypted, same key as recruit_file) until
-- the applicant clicks the emailed confirm link. Only then do they reach the hiring board.
-- Unconfirmed rows are deleted after they expire.
create table if not exists recruit_careers_pending (
  id serial primary key,
  shop_id text not null,
  job_id integer not null references recruit_job(id) on delete cascade,
  name text not null,
  email text not null,
  phone text not null default '',
  source text not null default 'careers',
  consent_at timestamptz not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  filename text not null,
  mime text not null,
  size integer not null,
  sha256 text not null,
  data_enc text,
  confirmed_at timestamptz,
  application_id integer,
  created_at timestamptz not null default now()
);
create index if not exists recruit_careers_pending_exp_idx on recruit_careers_pending (expires_at);

-- Rate limiting: one row per attempt, keyed by a salted hash (never a raw IP or email).
create table if not exists recruit_careers_hit (
  id bigserial primary key,
  bucket text not null,
  created_at timestamptz not null default now()
);
create index if not exists recruit_careers_hit_idx on recruit_careers_hit (bucket, created_at);
