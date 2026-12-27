-- GPU fairness for demo companies.
--
-- A demo shop is a live row in demo_company. Shop work keeps the card.
-- One person may have two jobs waiting (chat and image together).
-- Every live demo company shares one America/New_York day of GPU starts.
-- Receipt OCR, bid scoring, and document indexing have their own per-company
-- day caps. The numbers live in src/lib/gpu-fairness.ts and are passed in,
-- so this file does not hard-code them.
--
-- 0156 and 0178 stay unused. 0182 is left for the demo chat and image ceilings
-- (20 chats and 5 images). Those ceilings are also applied here so this
-- change stands on its own.
--
-- Applied once, in basename order, by scripts/migrate.mjs.

create table if not exists gpu_user_queue (
  id bigserial primary key,
  user_id text not null,
  shop_id text not null,
  kind text not null check (kind in ('chat', 'image')),
  lane text not null check (lane in ('prod', 'demo')),
  state text not null check (state in ('queued', 'running')),
  created_at timestamptz not null default now()
);

create index if not exists gpu_user_queue_user_idx on gpu_user_queue (user_id, state);
create index if not exists gpu_user_queue_lane_idx on gpu_user_queue (lane, kind, state);

create table if not exists gpu_demo_day (
  day date primary key,
  fleet_count integer not null default 0 check (fleet_count >= 0)
);

create table if not exists gpu_demo_shop_day (
  shop_id text not null,
  day date not null,
  kind text not null check (kind in ('chat', 'image', 'receipt', 'bid', 'index')),
  n integer not null default 0 check (n >= 0),
  primary key (shop_id, day, kind)
);

-- ai_image_jobs is created in 0122. A partial database that has not applied
-- that file yet skips the column. Production applies 0122 first.
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'ai_image_jobs'
  ) then
    alter table ai_image_jobs add column if not exists queue_id bigint;
  end if;
end $$;

create or replace function gpu_demo_take(
  p_shop text,
  p_kind text,
  p_fleet_cap int,
  p_shop_cap int
) returns text
language plpgsql
as $$
declare
  today date := (now() at time zone 'America/New_York')::date;
  is_demo boolean;
  fleet int;
  shop_n int;
begin
  if p_kind not in ('chat', 'image', 'receipt', 'bid', 'index') then
    raise exception 'unknown gpu kind';
  end if;

  select exists(
    select 1 from demo_company
    where shop_id = p_shop and expires_at > now()
  ) into is_demo;
  if not is_demo then
    return 'prod';
  end if;

  insert into gpu_demo_day (day, fleet_count) values (today, 0)
  on conflict (day) do nothing;

  select fleet_count into fleet
    from gpu_demo_day
   where day = today
   for update;
  if fleet >= p_fleet_cap then
    return 'fleet';
  end if;

  insert into gpu_demo_shop_day (shop_id, day, kind, n)
  values (p_shop, today, p_kind, 0)
  on conflict (shop_id, day, kind) do nothing;

  select n into shop_n
    from gpu_demo_shop_day
   where shop_id = p_shop and day = today and kind = p_kind
   for update;
  if shop_n >= p_shop_cap then
    return 'shop';
  end if;

  update gpu_demo_day set fleet_count = fleet_count + 1 where day = today;
  update gpu_demo_shop_day
     set n = n + 1
   where shop_id = p_shop and day = today and kind = p_kind;
  return 'ok';
end;
$$;

create or replace function gpu_demo_refund(p_shop text, p_kind text)
returns void
language plpgsql
as $$
declare
  today date := (now() at time zone 'America/New_York')::date;
  is_demo boolean;
begin
  select exists(
    select 1 from demo_company
    where shop_id = p_shop and expires_at > now()
  ) into is_demo;
  if not is_demo then
    return;
  end if;
  update gpu_demo_day
     set fleet_count = greatest(fleet_count - 1, 0)
   where day = today;
  update gpu_demo_shop_day
     set n = greatest(n - 1, 0)
   where shop_id = p_shop and day = today and kind = p_kind;
end;
$$;

-- Admit one waiting chat or image. 'user' is the per-person cap.
-- 'held' means a demo picture must wait for shop work.
-- Any other return value is the new queue row id.
create or replace function gpu_queue_admit(
  p_user text,
  p_shop text,
  p_kind text,
  p_lane text,
  p_user_max int,
  p_demo_image_max int
) returns text
language plpgsql
as $$
declare
  n int;
  demo_images int;
  prod_open int;
  new_id bigint;
begin
  if p_kind not in ('chat', 'image') then
    raise exception 'queue kind must be chat or image';
  end if;
  if p_lane not in ('prod', 'demo') then
    raise exception 'queue lane must be prod or demo';
  end if;

  delete from gpu_user_queue
   where (kind = 'chat' and created_at < now() - interval '30 minutes')
      or (kind = 'image' and created_at < now() - interval '15 minutes');

  perform pg_advisory_xact_lock(hashtext('gpu-user-queue'), hashtext(p_user));

  select count(*)::int into n
    from gpu_user_queue
   where user_id = p_user
     and (
       (kind = 'chat' and state = 'queued')
       or (kind = 'image' and state in ('queued', 'running'))
     );
  if n >= p_user_max then
    return 'user';
  end if;

  if p_kind = 'image' and p_lane = 'demo' then
    perform pg_advisory_xact_lock(hashtext('gpu-demo-image'), 0);
    select count(*)::int into prod_open
      from gpu_user_queue
     where lane = 'prod' and state in ('queued', 'running');
    if prod_open > 0 then
      return 'held';
    end if;
    select count(*)::int into demo_images
      from gpu_user_queue
     where lane = 'demo' and kind = 'image' and state in ('queued', 'running');
    if demo_images >= p_demo_image_max then
      return 'held';
    end if;
  end if;

  insert into gpu_user_queue (user_id, shop_id, kind, lane, state)
  values (p_user, p_shop, p_kind, p_lane, 'queued')
  returning id into new_id;
  return new_id::text;
end;
$$;

create or replace function gpu_queue_running(p_id bigint)
returns void
language plpgsql
as $$
begin
  if p_id is null or p_id <= 0 then
    return;
  end if;
  update gpu_user_queue set state = 'running' where id = p_id;
end;
$$;

create or replace function gpu_queue_release(p_id bigint)
returns void
language plpgsql
as $$
begin
  if p_id is null or p_id <= 0 then
    return;
  end if;
  delete from gpu_user_queue where id = p_id;
end;
$$;

create or replace function gpu_queue_release_job(p_job uuid)
returns void
language plpgsql
as $$
declare
  qid bigint;
begin
  select queue_id into qid from ai_image_jobs where id = p_job;
  if qid is null or qid <= 0 then
    return;
  end if;
  delete from gpu_user_queue where id = qid;
  update ai_image_jobs set queue_id = null where id = p_job;
end;
$$;
