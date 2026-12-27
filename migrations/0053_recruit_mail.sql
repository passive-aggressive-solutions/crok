-- Recruit, phase 4: candidate emails and interview scheduling.
-- Additive and idempotent. Applied once by scripts/migrate.mjs.

-- Every email sent to a candidate (the body is kept so the hiring team can see what was said).
create table if not exists recruit_message (
  id serial primary key,
  shop_id text not null,
  application_id integer not null references recruit_application(id) on delete cascade,
  template text not null check (template in ('invite', 'reject', 'general', 'confirmed')),
  to_email text not null,
  subject text not null,
  body text not null,
  status text not null default 'sent' check (status in ('sent', 'failed', 'logged')),
  error text not null default '',
  sent_by_user_id text not null default '',
  sent_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists recruit_message_app_idx on recruit_message (application_id, created_at);

-- Interviews. Staff propose 1-5 slots; the candidate picks one through a single-use link
-- (only the sha256 of the token is stored), or staff record the time directly.
create table if not exists recruit_interview (
  id serial primary key,
  shop_id text not null,
  application_id integer not null references recruit_application(id) on delete cascade,
  status text not null default 'proposed' check (status in ('proposed', 'scheduled', 'cancelled')),
  slots jsonb not null default '[]'::jsonb,
  starts_at timestamptz,
  duration_min integer not null default 60 check (duration_min between 15 and 480),
  location text not null default '',
  interviewer_ids integer[] not null default '{}',
  token_hash text,
  token_expires_at timestamptz,
  ics_uid text not null,
  ics_sequence integer not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists recruit_interview_app_idx on recruit_interview (application_id);
create unique index if not exists recruit_interview_token_idx on recruit_interview (token_hash) where token_hash is not null;
