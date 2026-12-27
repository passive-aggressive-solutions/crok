-- Down path for 0282_passkey_only_sign_in.sql. crok migrate does not apply this file.
-- Passkey-only sign-in goes away and every account signs in with the password first again.
-- Passkey rows are not touched. Safe to run twice.

alter table if exists shop_auth_policy drop column if exists passkey_only;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0282_passkey_only_sign_in.sql';
  end if;
end
$$;
