-- Down path for 0272_demo_leads.sql. crok migrate does not apply this file.
-- The lead ledger and the settings row go away, and the two form answers on
-- demo_signup. CRM accounts, contacts, and opportunities that were already
-- created from demo signups stay: they are ordinary CRM records now. Safe to
-- run twice.

drop table if exists demo_lead;
drop table if exists demo_lead_settings;
alter table if exists demo_signup drop constraint if exists demo_signup_message_len;
alter table if exists demo_signup drop column if exists message;
alter table if exists demo_signup drop column if exists wants_contact;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0272_demo_leads.sql';
  end if;
end
$$;
