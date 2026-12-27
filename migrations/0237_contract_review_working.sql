-- Working contract form for the unpublished revision.
-- A published review keeps the snapshot already stored on its row.
-- The working row has a null revision until publish binds and freezes it.
-- 0156 is reserved. 0178 is unused. 0236 is the lab GPU coder tier. This is 0237.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table contract_reviews alter column revision_id drop not null;

alter table contract_reviews add column if not exists scope_text text not null default '';

create unique index if not exists contract_reviews_working_uidx
  on contract_reviews (project_id)
  where revision_id is null;

-- Draft estimates that already have a published review get a working row.
-- Answers and reviewer dates are copied. Derived columns stay at their
-- defaults; the working form reads those from the estimate. Published rows
-- are not updated, so a frozen review keeps the values it already has.
-- bid_state arrives in 0174. A database that has not applied it yet skips
-- this copy; there is no draft flag to read.
do $backfill$
begin
  if to_regclass('public.contract_reviews') is null
     or to_regclass('public.projects') is null
     or to_regclass('public.estimate_revisions') is null then
    return;
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    return;
  end if;
  insert into contract_reviews (
    shop_id, project_id, revision_id, status,
    answers, engineering_on, install_on, shop_est_on, credit_on
  )
  select c.shop_id, c.project_id, null, 'open',
         c.answers, c.engineering_on, c.install_on, c.shop_est_on, c.credit_on
    from contract_reviews c
    join estimate_revisions r on r.id = c.revision_id
    join projects p on p.id = c.project_id
   where p.status = 'estimate'
     and coalesce(p.bid_state, 'draft') = 'draft'
     and r.rev = (select max(x.rev) from estimate_revisions x where x.project_id = c.project_id)
     and not exists (
       select 1 from contract_reviews w
        where w.project_id = c.project_id and w.revision_id is null
     );
end
$backfill$;
