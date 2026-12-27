-- Which enabled local model the Helper uses, and a product-doc index for it.
-- The index is CROK's own docs and screen help, not customer files.
-- Questions stay out of ai_access. That log stays append-only.
-- 0156 is reserved and unused. 0162 is left unused. 0166-0168 are chat. This file is 0169.
-- Additive only. Applied once, in basename order, by scripts/migrate.mjs.

create table if not exists helper_settings (
  shop_id text primary key,
  model_id text not null default '',
  backend text not null default 'modalix',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

alter table helper_settings add column if not exists backend text not null default 'modalix';

do $$
begin
  alter table helper_settings add constraint helper_settings_backend_chk
    check (backend in ('modalix', 'ollama'));
exception when duplicate_object then null;
end $$;

alter table helper_settings enable row level security;
alter table helper_settings force row level security;

drop policy if exists helper_settings_shop on helper_settings;
create policy helper_settings_shop on helper_settings
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

create table if not exists helper_knowledge (
  id bigserial primary key,
  source text not null check (source in ('doc', 'screen')),
  source_key text not null,
  chunk_no int not null,
  title text not null,
  body text not null,
  screen_id text not null default '',
  screen_no int not null default 0,
  audience text not null default 'any' check (audience in ('any', 'owner')),
  embedding double precision[] not null,
  updated_at timestamptz not null default now(),
  unique (source, source_key, chunk_no)
);

create index if not exists helper_knowledge_screen_idx on helper_knowledge (screen_id);
