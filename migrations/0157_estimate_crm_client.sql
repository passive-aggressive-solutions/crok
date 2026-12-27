-- Estimate client is a CRM account in the estimate's shop.
-- The free-text client column stays. Nothing here copies, matches, or clears it.
-- A deleted CRM account clears only the link (on delete set null).

alter table projects add column if not exists crm_account_id uuid;

do $crm_client$
begin
  if to_regclass('public.crm_accounts') is not null
     and not exists (select 1 from pg_constraint where conname = 'projects_crm_account_id_fkey') then
    alter table projects
      add constraint projects_crm_account_id_fkey
      foreign key (crm_account_id) references crm_accounts (id) on delete set null;
  end if;
end
$crm_client$;

create index if not exists projects_crm_account_idx
  on projects (crm_account_id)
  where crm_account_id is not null;
