-- Down path for 0264_active_shop.sql. crok migrate does not apply this file.
-- Drops the active shop preference and the company shop id index.
-- Company rows stay.

drop index if exists company_shop_id_lower_uidx;

alter table user_prefs drop constraint if exists user_prefs_active_shop_len;
alter table user_prefs drop column if exists active_shop_id;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0264_active_shop.sql';
  end if;
end
$$;
