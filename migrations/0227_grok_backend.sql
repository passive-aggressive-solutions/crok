-- Optional Grok (xAI) chat. Off until an owner or admin turns it on.
-- Token counts stay on ai_audit. The monthly cap stays on ai_caps.
-- This file only adds columns and one table. It does not rewrite or delete rows.
-- 0156 is reserved. 0178 is unused. 0226 is section images. This is 0227.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table ai_models add column if not exists backend text not null default 'local';
alter table ai_models drop constraint if exists ai_models_backend_check;
alter table ai_models add constraint ai_models_backend_check check (backend in ('local', 'grok'));

alter table ai_audit add column if not exists total_tokens int;
alter table ai_audit add column if not exists feature text not null default 'chat';
alter table ai_audit add column if not exists backend text not null default 'local';
alter table ai_audit drop constraint if exists ai_audit_feature_check;
alter table ai_audit add constraint ai_audit_feature_check check (feature in ('chat', 'helper', 'docs', 'image'));
alter table ai_audit drop constraint if exists ai_audit_backend_check;
alter table ai_audit add constraint ai_audit_backend_check check (backend in ('local', 'grok'));

alter table ai_caps add column if not exists grok_monthly_tokens int;
alter table ai_caps drop constraint if exists ai_caps_grok_monthly_check;
alter table ai_caps add constraint ai_caps_grok_monthly_check
  check (grok_monthly_tokens is null or grok_monthly_tokens between 1 and 1000000000);

create table if not exists ai_grok (
  shop_id text primary key,
  enabled boolean not null default false,
  acknowledged_at timestamptz,
  acknowledged_by text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

alter table ai_grok enable row level security;
alter table ai_grok force row level security;
drop policy if exists ai_grok_shop on ai_grok;
create policy ai_grok_shop on ai_grok
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
