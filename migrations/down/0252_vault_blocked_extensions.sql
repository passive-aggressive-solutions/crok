-- Down path for 0252_vault_blocked_extensions.sql. crok migrate does not apply this file.
-- The CROK Vault blocklist column goes away. Code before 0252 does not read it. Safe to run twice.

alter table drawing_vault_settings drop constraint if exists drawing_vault_settings_blocked_check;
alter table drawing_vault_settings drop column if exists blocked_extensions;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0252_vault_blocked_extensions.sql';
  end if;
end
$$;
