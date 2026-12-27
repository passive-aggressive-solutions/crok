-- Local AI chat. Threads and message bodies belong to one user in one shop.
-- Owners can see the audit (who, model, counts, outcome) but not the text.
-- Message text is sealed in the app; this table never has a plaintext body column.

create table if not exists ai_threads (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  user_id text not null,
  title text not null default '',
  model_id text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_threads_owner_idx on ai_threads (shop_id, user_id, updated_at desc);

create table if not exists ai_messages (
  id bigserial primary key,
  thread_id uuid not null references ai_threads(id) on delete cascade,
  shop_id text not null,
  user_id text not null,
  role text not null check (role in ('user', 'assistant')),
  body_sealed text not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_messages_thread_idx on ai_messages (thread_id, id);

create table if not exists ai_models (
  id serial primary key,
  shop_id text not null,
  display_name text not null check (char_length(display_name) between 1 and 60),
  model_id text not null check (char_length(model_id) between 1 and 80),
  enabled boolean not null default true,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);
create unique index if not exists ai_models_shop_model_idx on ai_models (shop_id, model_id);

create table if not exists ai_caps (
  shop_id text primary key,
  user_daily_requests int not null default 40 check (user_daily_requests between 1 and 100000),
  shop_daily_requests int not null default 400 check (shop_daily_requests between 1 and 1000000),
  user_daily_tokens int check (user_daily_tokens is null or user_daily_tokens between 1 and 100000000),
  shop_daily_tokens int check (shop_daily_tokens is null or shop_daily_tokens between 1 and 1000000000),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists ai_audit (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  thread_id uuid references ai_threads(id) on delete set null,
  model_id text not null default '',
  prompt_tokens int,
  completion_tokens int,
  outcome text not null check (outcome in ('ok', 'error', 'capped', 'busy')),
  created_at timestamptz not null default now()
);
create index if not exists ai_audit_shop_idx on ai_audit (shop_id, created_at desc);
create index if not exists ai_audit_user_day_idx on ai_audit (shop_id, user_id, created_at desc);
