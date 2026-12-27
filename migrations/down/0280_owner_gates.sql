-- Down path for 0280_owner_gates.sql. crok migrate does not apply this file.
-- Merge and deploy approvals recorded in CROK are dropped. Turn CROK_DEPLOY_APPROVAL_REQUIRED off first,
-- and remove crok/owner-approval from the required statuses on main, or merges and production deploys stop.
-- Safe to run twice.

drop table if exists owner_merge_approvals;
drop table if exists owner_deploy_approvals;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0280_owner_gates.sql';
  end if;
end
$$;
