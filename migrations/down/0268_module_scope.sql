-- Down path for 0268_module_scope.sql. crok migrate does not apply this file.

drop policy if exists module_scope_audit_shop on module_scope_audit;
drop policy if exists module_scope_share_shop on module_scope_share;
drop policy if exists module_scope_location_shop on module_scope_location;
drop policy if exists module_scope_shop on module_scope;
alter table module_scope_audit no force row level security;
alter table module_scope_share no force row level security;
alter table module_scope_location no force row level security;
alter table module_scope no force row level security;
alter table module_scope_audit disable row level security;
alter table module_scope_share disable row level security;
alter table module_scope_location disable row level security;
alter table module_scope disable row level security;
drop trigger if exists parts_require_office on parts;
drop function if exists parts_require_office();
drop policy if exists part_office_backfill_report_shop on part_office_backfill_report;
alter table part_office_backfill_report no force row level security;
alter table part_office_backfill_report disable row level security;
drop table if exists part_office_backfill_report;
drop trigger if exists module_scope_audit_freeze on module_scope_audit;
drop function if exists module_scope_audit_freeze();
drop table if exists module_scope_audit;
drop table if exists module_scope_share;
drop table if exists module_scope_location;
drop table if exists module_scope;
alter table parts drop constraint if exists parts_office_fk;
drop index if exists parts_office_idx;
alter table parts drop column if exists office_id;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0268_module_scope.sql';
  end if;
end
$$;
