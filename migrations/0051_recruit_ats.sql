-- Recruit, phase 2: applicant tracking. Candidates, applications on a stage board, notes,
-- interview scorecards, private resumes and an access log. Internal only, nothing public.
-- Additive and idempotent. Applied once by scripts/migrate.mjs.

create table if not exists recruit_candidate (
  id serial primary key,
  shop_id text not null,
  name text not null,
  email text not null default '',
  phone text not null default '',
  source text not null default 'manual',
  consent_at timestamptz,
  purge_after date,
  is_demo boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists recruit_candidate_shop_idx on recruit_candidate (shop_id, lower(email));

create table if not exists recruit_application (
  id serial primary key,
  shop_id text not null,
  job_id integer not null references recruit_job(id) on delete cascade,
  candidate_id integer not null references recruit_candidate(id) on delete cascade,
  stage_id integer references recruit_stage(id) on delete set null,
  rejected_reason text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (job_id, candidate_id)
);
create index if not exists recruit_application_job_idx on recruit_application (shop_id, job_id);

create table if not exists recruit_note (
  id serial primary key,
  application_id integer not null references recruit_application(id) on delete cascade,
  author_employee_id integer,
  author_name text not null default '',
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists recruit_note_app_idx on recruit_note (application_id, created_at);

create table if not exists recruit_scorecard (
  id serial primary key,
  application_id integer not null references recruit_application(id) on delete cascade,
  employee_id integer not null,
  author_name text not null default '',
  rating integer check (rating between 1 and 4),
  recommendation text not null default '' check (recommendation in ('', 'strong_no', 'no', 'yes', 'strong_yes')),
  notes text not null default '',
  submitted_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (application_id, employee_id)
);

-- Resumes. Bytes are AES-256-GCM encrypted before they reach the database (data_enc, base64).
-- storage says where the bytes live: 'db' today, a Knox volume once job files move (volume plan phase 6).
-- scan_status is set by a virus scanner; 'infected' files can never be opened.
create table if not exists recruit_file (
  id serial primary key,
  shop_id text not null,
  application_id integer not null references recruit_application(id) on delete cascade,
  filename text not null,
  mime text not null,
  size integer not null,
  sha256 text not null,
  scan_status text not null default 'pending' check (scan_status in ('pending', 'clean', 'infected', 'error')),
  scanned_at timestamptz,
  storage text not null default 'db',
  volume_key text,
  data_enc text,
  uploaded_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists recruit_file_app_idx on recruit_file (application_id);
create index if not exists recruit_file_scan_idx on recruit_file (scan_status) where scan_status = 'pending';

-- Access log: every view of a candidate, resume open, stage move, note and scorecard.
create table if not exists recruit_event (
  id bigserial primary key,
  shop_id text not null,
  application_id integer,
  candidate_id integer,
  actor_user_id text not null default '',
  actor_name text not null default '',
  action text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists recruit_event_app_idx on recruit_event (shop_id, application_id, created_at desc);
