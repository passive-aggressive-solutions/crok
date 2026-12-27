-- Down path for 0284_alerts_and_lan_only.sql. crok migrate does not apply this file.
-- Alert rules and alert history are dropped, and LAN-only mode goes away (every network is answered
-- again). Take a dump first if the alert history matters. Safe to run twice.

drop table if exists crok_lan_only;
drop table if exists crok_alert;
drop table if exists crok_alert_rule;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0284_alerts_and_lan_only.sql';
  end if;
end
$$;
