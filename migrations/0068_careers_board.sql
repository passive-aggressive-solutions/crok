-- Careers board MVP: nationwide job board filters and a consent version log.
-- Additive and idempotent. Nothing is dropped or rewritten.
--   recruit_job.state  : two-letter US state / DC code, '' when not set.
--   recruit_job.remote : 'onsite' | 'hybrid' | 'remote'.
--   recruit_careers_consent : which consent text version an applicant agreed to, and when.

alter table recruit_job add column if not exists state text not null default '';
alter table recruit_job add column if not exists remote text not null default 'onsite';
create index if not exists recruit_job_board_idx on recruit_job (status, state, remote);

create table if not exists recruit_careers_consent (
  id serial primary key,
  shop_id text not null,
  job_id integer,
  pending_id integer,
  application_id integer,
  email_hash text not null,
  consent_version text not null,
  consent_text_sha256 text not null,
  purpose text not null default 'application',
  created_at timestamptz not null default now(),
  confirmed_at timestamptz
);
create index if not exists recruit_careers_consent_pending_idx on recruit_careers_consent (pending_id);
create index if not exists recruit_careers_consent_email_idx on recruit_careers_consent (shop_id, email_hash);
