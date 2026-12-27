-- Studio jobs: pictures and short videos made on the shop GPU.
-- The file itself lives in the person's My Files, in the AI Studio folder.
-- This table stores the job, not the bytes. The prompt is sealed.
-- Nothing in this table expires. CROK does not auto-delete the file.
-- 0274 is ai model default on sbot/local-ai-model-rename-default (and sbot/batch-63-64).
-- This file is 0275. 0156 is reserved. 0178 is unused. 0246 stays unused.
--
-- Down path: migrations/down/0275_ai_studio.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists ai_studio_jobs (
  id uuid primary key,
  shop_id text not null,
  user_id text not null,
  gateway_id text not null default '',
  kind text not null check (kind in ('image', 'video')),
  model_id text not null,
  prompt_sealed text not null,
  negative_sealed text not null default '',
  status text not null check (status in ('queued', 'waiting', 'rendering', 'saving', 'done', 'failed', 'canceled')),
  progress int not null default 0 check (progress between 0 and 100),
  position int not null default 0,
  eta_seconds int,
  elapsed_seconds int,
  width int not null,
  height int not null,
  duration_seconds int not null default 0,
  steps int not null,
  smooth boolean not null default false,
  upscale boolean not null default false,
  file_id text not null default '',
  file_name text not null default '',
  error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ai_studio_jobs_shop_idx on ai_studio_jobs (shop_id, created_at desc);

-- Own rows, plus every row in the shop when the request sets crok.ai_manage.
-- The app sets that only for an owner or admin. A missing setting matches no extra rows.
alter table ai_studio_jobs enable row level security;
alter table ai_studio_jobs force row level security;

drop policy if exists ai_studio_jobs_shop on ai_studio_jobs;
create policy ai_studio_jobs_shop on ai_studio_jobs
  using (
    shop_id = current_setting('crok.shop_id', true)
    and (
      user_id = current_setting('crok.user_id', true)
      or current_setting('crok.ai_manage', true) = '1'
    )
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and (
      user_id = current_setting('crok.user_id', true)
      or current_setting('crok.ai_manage', true) = '1'
    )
  );
