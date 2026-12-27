-- Demo companies cannot spend a raised Local AI cap.
--
-- ai_reserve_request and ai_reserve_image read ai_caps and ai_image_caps.
-- A demo owner can pass the app's owner check and store 100000 / 1000000.
-- This replaces those two functions so a shop in demo_company is limited to
-- the fixed ceilings even when the stored row is higher. A lower stored cap
-- stays lower. The row itself is not rewritten.
--
-- The numbers match src/lib/demo-ai-caps.ts:
--   chats:  20 per person per day, and 20 per shop per day
--   images:  5 per person per day, and  5 per shop per day
--
-- A role that cannot read demo_company is treated as an ordinary shop.
-- The application role owns that table and can read it, which is the role
-- a demo owner uses. 0181 is the GPU lease. This file does not add a table.
--
-- Applied once, in basename order, by scripts/migrate.mjs. Running it again
-- replaces the same two functions.

create or replace function ai_reserve_request(
  p_shop text,
  p_user text,
  p_thread uuid,
  p_model text
) returns bigint
language plpgsql
as $$
declare
  caps public.ai_caps%rowtype;
  user_requests int;
  shop_requests int;
  user_tokens int;
  shop_tokens int;
  new_id bigint;
  demo_shop boolean := false;
begin
  insert into public.ai_caps (shop_id) values (p_shop)
  on conflict (shop_id) do nothing;

  select * into caps
    from public.ai_caps
   where shop_id = p_shop
   for update;

  begin
    if to_regclass('public.demo_company') is not null then
      execute 'select exists (select 1 from public.demo_company where shop_id = $1)'
        into demo_shop
        using p_shop;
    end if;
  exception
    when insufficient_privilege or undefined_table then
      demo_shop := false;
  end;

  if demo_shop then
    caps.user_daily_requests := least(caps.user_daily_requests, 20);
    caps.shop_daily_requests := least(caps.shop_daily_requests, 20);
  end if;

  select
    count(*) filter (where user_id = p_user and outcome in ('ok', 'held'))::int,
    count(*) filter (where outcome in ('ok', 'held'))::int,
    coalesce(sum(coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0)) filter (where user_id = p_user and outcome = 'ok'), 0)::int,
    coalesce(sum(coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0)) filter (where outcome = 'ok'), 0)::int
  into user_requests, shop_requests, user_tokens, shop_tokens
  from public.ai_audit
  where shop_id = p_shop
    and created_at >= date_trunc('day', now());

  if user_requests >= caps.user_daily_requests
     or shop_requests >= caps.shop_daily_requests
     or (caps.user_daily_tokens is not null and user_tokens >= caps.user_daily_tokens)
     or (caps.shop_daily_tokens is not null and shop_tokens >= caps.shop_daily_tokens)
  then
    return null;
  end if;

  insert into public.ai_audit (shop_id, user_id, thread_id, model_id, outcome)
  values (p_shop, p_user, p_thread, p_model, 'held')
  returning id into new_id;

  return new_id;
end;
$$;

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
  demo_shop boolean := false;
begin
  insert into public.ai_image_caps (shop_id) values (p_shop)
  on conflict (shop_id) do nothing;

  select * into caps
    from public.ai_image_caps
   where shop_id = p_shop
   for update;

  begin
    if to_regclass('public.demo_company') is not null then
      execute 'select exists (select 1 from public.demo_company where shop_id = $1)'
        into demo_shop
        using p_shop;
    end if;
  exception
    when insufficient_privilege or undefined_table then
      demo_shop := false;
  end;

  if demo_shop then
    caps.user_daily_images := least(caps.user_daily_images, 5);
    caps.shop_daily_images := least(caps.shop_daily_images, 5);
  end if;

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
