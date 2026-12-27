-- ME homepage (S-12) widget layout, one row per user. layout is validated in
-- src/lib/home-layout.ts before it is written; unknown keys are dropped.
create table if not exists user_home_prefs (
  user_id text primary key,
  layout jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
