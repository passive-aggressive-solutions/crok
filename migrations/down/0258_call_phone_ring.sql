-- Down path for 0258_call_phone_ring.sql. crok migrate does not apply this file.
-- Phone subscriptions and ring rows go away. Chat threads stay.
-- Safe to run twice.

drop table if exists call_phone_rings;
drop table if exists call_push_devices;

alter table chat_prefs drop column if exists phone_ring;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0258_call_phone_ring.sql';
  end if;
end
$$;
