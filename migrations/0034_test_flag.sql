-- Hidden test-data flag. Every estimate/job (projects), change order and field job that exists when
-- this runs is marked as test data (the owner: all current data is test). New rows default to false.
-- CRM companies: only the seeded test set (name "TEST …" plus the [crm-test-seed] marker) is marked.
-- Names are not changed; the UI shows a small TEST badge.
alter table projects add column if not exists is_test boolean not null default false;
update projects set is_test = true where is_test = false;

alter table change_orders add column if not exists is_test boolean not null default false;
update change_orders set is_test = true where is_test = false;

alter table crm_accounts add column if not exists is_test boolean not null default false;
update crm_accounts set is_test = true
  where is_test = false and name like 'TEST %' and notes like '%[crm-test-seed]%';

-- field_jobs is created on demand by the Job screen, so it may not exist yet.
do $t$ begin
  if to_regclass('field_jobs') is not null then
    alter table field_jobs add column if not exists is_test boolean not null default false;
    update field_jobs set is_test = true where is_test = false;
  end if;
end $t$;
