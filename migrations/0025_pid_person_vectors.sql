-- Person vectors for the plant PID.
-- person_id is employees.id in this book. No foreign key into Core.
-- A missing score row is missing. Do not insert a 50.

create table if not exists pid_person_role (
  person_id integer not null,
  role_slug text not null,
  share double precision not null default 1,
  assigned_at timestamptz not null default now(),
  primary key (person_id, role_slug)
);

create table if not exists pid_person_score (
  id bigserial primary key,
  person_id integer not null,
  axis text not null,
  score double precision,
  source text not null,
  reliability double precision not null default 0.5,
  scored_by text,
  scored_at timestamptz not null default now(),
  note text not null default ''
);

create index if not exists pid_person_score_latest_idx
  on pid_person_score (person_id, axis, scored_at desc);
