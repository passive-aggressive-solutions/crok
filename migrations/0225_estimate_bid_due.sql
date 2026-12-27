-- This estimate due date lives on the estimate.
-- The contract form shows this same date.
-- A review that already has a date is copied when the estimate date is empty.
-- 0156 is reserved. 0178 is unused. 0224 is the helper gateway.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $$
begin
  if to_regclass('public.projects') is null then
    return;
  end if;
  alter table projects add column if not exists bid_due date;
  if to_regclass('public.contract_reviews') is null then
    return;
  end if;
  update projects p
     set bid_due = src.bid_due
    from (
      select distinct on (project_id) project_id, bid_due
        from contract_reviews
       where bid_due is not null
       order by project_id, id desc
    ) src
   where p.id = src.project_id
     and p.bid_due is null;
end $$;
