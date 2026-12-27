-- PID cockpit v2: tuning versions, audit log and hourly samples.
-- Additive only: new tables and indexes, nothing dropped or rewritten.
-- Preview builds share the production database, so every statement is idempotent.

create table if not exists pid_knobs (
  id text primary key,
  magnitude double precision not null,
  updated_at timestamptz not null default now()
);

create table if not exists pid_tuning (
  version integer primary key,
  sp double precision not null default 72,
  kp double precision not null default 1.1,
  ki double precision not null default 0.15,
  kd double precision not null default 0.4,
  i_max double precision not null default 6,
  out_max double precision not null default 100,
  note text not null default '',
  set_by text,
  set_at timestamptz not null default now()
);

insert into pid_tuning (version, note) values (1, 'Defaults') on conflict (version) do nothing;

create table if not exists pid_tuning_audit (
  id bigserial primary key,
  kind text not null,
  field text not null,
  old_value double precision,
  new_value double precision not null,
  tuning_version integer,
  note text not null default '',
  changed_by text,
  changed_at timestamptz not null default now()
);

create index if not exists pid_tuning_audit_at_idx on pid_tuning_audit (changed_at desc);

create table if not exists pid_samples (
  ts timestamptz primary key,
  pv double precision not null,
  sp double precision not null,
  error double precision not null,
  p double precision not null,
  i double precision not null,
  d double precision not null,
  output double precision not null,
  integral double precision not null,
  saturated boolean not null default false,
  tuning_version integer not null,
  drivers jsonb not null default '{}'::jsonb
);
