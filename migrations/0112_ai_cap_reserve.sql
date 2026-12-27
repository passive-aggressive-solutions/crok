-- Reserve one Local AI request before the model is called.
--
-- The app used to count today's audit rows, call the model, then insert.
-- Concurrent sends all saw "under the cap" and all went through.
-- This function locks the shop's cap row, counts, and inserts in that same
-- transaction. A row id comes back only when the shop is still under the cap.
-- The model call happens after this returns, so the lock is not held while
-- the GPU works.
--
-- The inserted row is 'held'. It counts toward the request cap. A finished
-- call becomes 'ok' and keeps the tokens. A failed or busy call becomes
-- 'error' or 'busy', and those do not count. A process that dies mid-call
-- leaves 'held', which still counts, so a crash cannot open the cap.

alter table ai_audit drop constraint if exists ai_audit_outcome_check;
alter table ai_audit add constraint ai_audit_outcome_check
  check (outcome in ('ok', 'error', 'capped', 'busy', 'held'));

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
begin
  insert into public.ai_caps (shop_id) values (p_shop)
  on conflict (shop_id) do nothing;

  select * into caps
    from public.ai_caps
   where shop_id = p_shop
   for update;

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
