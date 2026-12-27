-- Demo signup leads. Additive only.
--
-- A prospect who confirms the email on the public Try a demo page becomes a
-- lead in the CRM of one "leads shop" (an account, a contact, and a lead-stage
-- opportunity tagged "Demo"). The owner gets one email. This file adds:
--
--   demo_signup.wants_contact, demo_signup.message
--                     Two optional answers from the form. They are copied to
--                     the lead when the email is confirmed.
--   demo_lead_settings One row. Which shop receives the leads and which address
--                     is emailed. Blank means the software owner's own shop and
--                     the software owner's address. Only the software owner can
--                     change it (checked in the app).
--   demo_lead         One row per confirmed signup: the ledger that keeps a retry
--                     from adding a second lead, remembers whether the alert went
--                     out, and points at the CRM rows. It lives in the leads shop,
--                     not in the demo copy, so wiping an expired demo never
--                     touches it. Nothing deletes a lead on a timer.
--
-- Row security: both tables are forced. demo_lead follows the shop policy
-- (shop_id = crok.shop_id) and also opens to crok.install_scope = 'on', which
-- only the confirmation step and the owner alert set, because a signed-out
-- visitor has no shop. demo_lead_settings has no shop and uses the install
-- policy alone (like pipeline_live_events in 0261). A shop transaction that sets
-- neither reads nothing from either table.
--
-- No CRM table is altered. 0156 is reserved and unused. 0178 is unused.
-- Down path: migrations/down/0272_demo_leads.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table demo_signup add column if not exists wants_contact boolean not null default false;
alter table demo_signup add column if not exists message text not null default '';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'demo_signup_message_len') then
    alter table demo_signup
      add constraint demo_signup_message_len check (char_length(message) <= 1000);
  end if;
end
$$;

create table if not exists demo_lead_settings (
  id boolean primary key default true check (id),
  shop_id text not null default '',
  alert_email text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint demo_lead_settings_alert_len check (char_length(alert_email) <= 320)
);

create table if not exists demo_lead (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  signup_id bigint not null,
  email text not null,
  name text not null,
  industry_id text not null,
  wants_contact boolean not null default false,
  message text not null default '',
  signed_up_at timestamptz not null,
  verified_at timestamptz not null,
  account_id uuid,
  opportunity_id uuid,
  alerted_at timestamptz,
  created_at timestamptz not null default now(),
  constraint demo_lead_message_len check (char_length(message) <= 1000)
);

-- One lead per signup. A second signup by the same email is a new lead on the
-- same CRM account.
create unique index if not exists demo_lead_signup_idx on demo_lead (signup_id, lower(email));
create index if not exists demo_lead_email_idx on demo_lead (shop_id, lower(email), created_at);
create index if not exists demo_lead_unalerted_idx on demo_lead (created_at) where alerted_at is null;

alter table demo_lead enable row level security;
alter table demo_lead force row level security;
drop policy if exists demo_lead_shop on demo_lead;
create policy demo_lead_shop on demo_lead
  using (
    shop_id = current_setting('crok.shop_id', true)
    or current_setting('crok.install_scope', true) = 'on'
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    or current_setting('crok.install_scope', true) = 'on'
  );

alter table demo_lead_settings enable row level security;
alter table demo_lead_settings force row level security;
drop policy if exists demo_lead_settings_install on demo_lead_settings;
create policy demo_lead_settings_install on demo_lead_settings
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
