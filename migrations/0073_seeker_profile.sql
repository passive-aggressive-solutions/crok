-- Careers resume bank, MVP step 2: job-seeker profile + resume.
-- Belongs to the separate seeker pool (0072). Nothing here joins to employee tables.
-- Visibility defaults to 'anonymous'; employer search (step 3) only reads profiles with MFA on
-- and visibility <> 'hidden'. Deleting seeker_user cascades everything below.
-- Additive and idempotent.

create table if not exists seeker_profile (
  seeker_id text primary key references seeker_user ("id") on delete cascade,
  headline text not null default '',
  summary text not null default '',
  city text not null default '',
  state text not null default '',
  remote text not null default 'onsite' check (remote in ('onsite', 'hybrid', 'remote', 'any')),
  years_experience integer not null default 0 check (years_experience between 0 and 60),
  availability text not null default 'open' check (availability in ('now', 'open', 'passive', 'not_looking')),
  willing_to_relocate boolean not null default false,
  visibility text not null default 'anonymous' check (visibility in ('hidden', 'anonymous', 'named')),
  search_text text not null default '',
  search_tsv tsvector,
  last_active_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '12 months'),
  expiry_warned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists seeker_profile_state_idx on seeker_profile (state);
create index if not exists seeker_profile_remote_idx on seeker_profile (remote);
create index if not exists seeker_profile_years_idx on seeker_profile (years_experience);
create index if not exists seeker_profile_avail_idx on seeker_profile (availability);
create index if not exists seeker_profile_vis_idx on seeker_profile (visibility);
create index if not exists seeker_profile_expires_idx on seeker_profile (expires_at);
create index if not exists seeker_profile_tsv_idx on seeker_profile using gin (search_tsv);

create table if not exists seeker_skill (
  id serial primary key,
  seeker_id text not null references seeker_user ("id") on delete cascade,
  name text not null,
  years integer check (years is null or years between 0 and 60),
  unique (seeker_id, name)
);
create index if not exists seeker_skill_name_idx on seeker_skill (lower(name));

create table if not exists seeker_cert (
  id serial primary key,
  seeker_id text not null references seeker_user ("id") on delete cascade,
  name text not null,
  issuer text not null default '',
  expires_on date
);
create index if not exists seeker_cert_seeker_idx on seeker_cert (seeker_id);

-- Resume files. Uploads land as 'quarantine' (encrypted, never served or searched) until the
-- virus scan says 'clean'. text_redacted is the extracted text with contact details removed;
-- it is what search indexes, never the raw file.
create table if not exists seeker_file (
  id serial primary key,
  seeker_id text not null references seeker_user ("id") on delete cascade,
  filename text not null,
  mime text not null,
  size integer not null,
  sha256 text not null,
  scan_status text not null default 'quarantine' check (scan_status in ('quarantine', 'clean', 'infected', 'error')),
  scanned_at timestamptz,
  data_enc text,
  text_redacted text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists seeker_file_seeker_idx on seeker_file (seeker_id);
create index if not exists seeker_file_scan_idx on seeker_file (scan_status) where scan_status in ('quarantine', 'error');
