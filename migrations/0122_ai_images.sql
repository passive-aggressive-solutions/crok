-- Local image generation.
-- The library is sealed like chat: prompt and png open only for the owner.
-- The usage log records who, which model, when, image count, and seconds.
-- It has no prompt column and no image column.

create table if not exists ai_image_models (
  id serial primary key,
  shop_id text not null,
  display_name text not null check (char_length(display_name) between 1 and 60),
  model_id text not null check (model_id in ('sdxl', 'flux-schnell')),
  enabled boolean not null default true,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);
create unique index if not exists ai_image_models_shop_model_idx on ai_image_models (shop_id, model_id);

create table if not exists ai_image_caps (
  shop_id text primary key,
  user_daily_images int not null default 20 check (user_daily_images between 1 and 100000),
  shop_daily_images int not null default 100 check (shop_daily_images between 1 and 1000000),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- Shop filter. The minor-safety floor is not a column: it cannot be turned off.
create table if not exists ai_image_filter (
  shop_id text primary key,
  block_sexual boolean not null default true,
  block_violence boolean not null default true,
  extra_terms text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  check (char_length(extra_terms) <= 2000)
);

create table if not exists ai_images (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  user_id text not null,
  model_id text not null,
  width int not null,
  height int not null,
  steps int not null,
  seed int not null,
  prompt_sealed text not null,
  png_sealed text not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_images_owner_idx on ai_images (shop_id, user_id, created_at desc);

-- Usage log. Who, model, when, image count, seconds. Never the prompt or the picture.
create table if not exists ai_image_usage (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  model_id text not null,
  image_count int not null default 0 check (image_count >= 0),
  seconds numeric not null default 0 check (seconds >= 0),
  outcome text not null check (outcome in ('ok', 'error', 'capped', 'busy', 'blocked', 'held')),
  created_at timestamptz not null default now()
);
create index if not exists ai_image_usage_shop_idx on ai_image_usage (shop_id, created_at desc);
create index if not exists ai_image_usage_user_day_idx on ai_image_usage (shop_id, user_id, created_at desc);

create table if not exists ai_image_jobs (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  user_id text not null,
  gateway_id text not null,
  model_id text not null,
  width int not null,
  height int not null,
  steps int not null,
  seed int not null,
  prompt_sealed text not null,
  usage_id bigint not null,
  status text not null check (status in ('queued', 'running', 'saving', 'done', 'error')),
  image_id uuid,
  eta_seconds int not null default 0,
  estimate text not null default 'baseline' check (estimate in ('baseline', 'measured')),
  position int not null default 1,
  created_at timestamptz not null default now()
);
create index if not exists ai_image_jobs_owner_idx on ai_image_jobs (shop_id, user_id, created_at desc);

-- Reserve one image before the GPU is asked.
-- Locks the shop cap row, counts today's images, and inserts 'held' in that
-- transaction. A failed call becomes 'error' and drops the count. 'held'
-- still counts, so a crash cannot open the cap.
create or replace function ai_reserve_image(
  p_shop text,
  p_user text,
  p_model text
) returns bigint
language plpgsql
as $$
declare
  caps public.ai_image_caps%rowtype;
  user_images int;
  shop_images int;
  new_id bigint;
begin
  insert into public.ai_image_caps (shop_id) values (p_shop)
  on conflict (shop_id) do nothing;

  select * into caps
    from public.ai_image_caps
   where shop_id = p_shop
   for update;

  select
    coalesce(sum(image_count) filter (where user_id = p_user and outcome in ('ok', 'held')), 0)::int,
    coalesce(sum(image_count) filter (where outcome in ('ok', 'held')), 0)::int
  into user_images, shop_images
  from public.ai_image_usage
  where shop_id = p_shop
    and created_at >= date_trunc('day', now());

  if user_images >= caps.user_daily_images
     or shop_images >= caps.shop_daily_images
  then
    return null;
  end if;

  insert into public.ai_image_usage (shop_id, user_id, model_id, image_count, seconds, outcome)
  values (p_shop, p_user, p_model, 1, 0, 'held')
  returning id into new_id;

  return new_id;
end;
$$;

-- Same rule as the document library: the app role owns these tables, so row
-- security has to be forced or the owner skips it. Pictures and in-flight
-- jobs stay with the person who asked. Models, caps, the filter, and the
-- usage log are shop-wide. The usage log has no prompt and no picture.
-- A missing crok.shop_id matches nothing.

alter table ai_image_models enable row level security;
alter table ai_image_models force row level security;
alter table ai_image_caps enable row level security;
alter table ai_image_caps force row level security;
alter table ai_image_filter enable row level security;
alter table ai_image_filter force row level security;
alter table ai_images enable row level security;
alter table ai_images force row level security;
alter table ai_image_usage enable row level security;
alter table ai_image_usage force row level security;
alter table ai_image_jobs enable row level security;
alter table ai_image_jobs force row level security;

drop policy if exists ai_image_models_shop on ai_image_models;
create policy ai_image_models_shop on ai_image_models
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_image_caps_shop on ai_image_caps;
create policy ai_image_caps_shop on ai_image_caps
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_image_filter_shop on ai_image_filter;
create policy ai_image_filter_shop on ai_image_filter
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_image_usage_shop on ai_image_usage;
create policy ai_image_usage_shop on ai_image_usage
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_images_owner on ai_images;
create policy ai_images_owner on ai_images
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );

drop policy if exists ai_image_jobs_owner on ai_image_jobs;
create policy ai_image_jobs_owner on ai_image_jobs
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
