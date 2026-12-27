-- Down path for 0266_api_core.sql. crok migrate does not apply this file.
-- Drops the API key, the module switch, and the audit log.
-- Estimate rows stay.

drop policy if exists api_audit_shop on api_audit;
drop policy if exists api_key_shop on api_key;
drop policy if exists shop_module_entitlement_shop on shop_module_entitlement;
alter table api_audit no force row level security;
alter table api_key no force row level security;
alter table shop_module_entitlement no force row level security;
alter table api_audit disable row level security;
alter table api_key disable row level security;
alter table shop_module_entitlement disable row level security;
drop trigger if exists api_audit_freeze on api_audit;
drop function if exists api_audit_freeze();
drop table if exists api_audit;
drop table if exists api_key;
drop table if exists shop_module_entitlement;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0266_api_core.sql';
  end if;
end
$$;
