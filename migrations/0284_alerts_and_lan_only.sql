-- Health and deploy alerts, and LAN-only mode. Both are install-wide and off by default.
--
-- crok_alert_rule  one row per alert rule an operator saved (on/off, threshold, email). A rule with no
--                  row is off. Diagnostics > Alerts writes it.
-- crok_alert       one row per alert. Open while its rule keeps firing; cleared_at is set on the first
--                  check where it does not. Rows are history: nothing deletes them and there is no
--                  time-based cleanup. At most one open alert per rule.
-- crok_lan_only    the single LAN-only row (id = 1). Off until an owner turns it on after step-up.
--
-- Additive only: three new tables. No existing table or row changes.
-- Row security is forced with an install policy (crok.install_scope = 'on'), like pipeline_stage_events.
-- 0280 to 0283 are taken by other open changes. This file is 0284.
--
-- Down path: migrations/down/0284_alerts_and_lan_only.sql. crok migrate does not run it.
-- Low risk: with no saved rule the alert check reads nothing, and LAN-only stays off with no row.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists crok_alert_rule (
  rule_key text primary key,
  enabled boolean not null default false,
  threshold double precision not null,
  email boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  constraint crok_alert_rule_key_chk check (rule_key ~ '^[a-z_]{2,40}$')
);

create table if not exists crok_alert (
  id bigserial primary key,
  rule_key text not null,
  severity text not null default 'warn',
  message text not null default '',
  value double precision,
  threshold double precision,
  raised_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  cleared_at timestamptz,
  cleared_why text,
  acked_at timestamptz,
  acked_by text,
  constraint crok_alert_key_chk check (rule_key ~ '^[a-z_]{2,40}$'),
  constraint crok_alert_severity_chk check (severity in ('warn', 'critical')),
  constraint crok_alert_cleared_why_chk check (cleared_why is null or cleared_why in ('recovered', 'rule off'))
);

create unique index if not exists crok_alert_one_open_idx on crok_alert (rule_key) where cleared_at is null;
create index if not exists crok_alert_recent_idx on crok_alert (id desc);

create table if not exists crok_lan_only (
  id smallint primary key default 1,
  enabled boolean not null default false,
  cidrs text[] not null default array['10.0.0.0/8', '172.16.0.0/12', '192.' || '168.0.0/16', '100.' || '64.0.0/10', 'fc00::/7']::text[],
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  constraint crok_lan_only_single_chk check (id = 1),
  constraint crok_lan_only_cidrs_chk check (cardinality(cidrs) between 1 and 32)
);

alter table crok_alert_rule enable row level security;
alter table crok_alert_rule force row level security;
drop policy if exists crok_alert_rule_install on crok_alert_rule;
create policy crok_alert_rule_install on crok_alert_rule
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table crok_alert enable row level security;
alter table crok_alert force row level security;
drop policy if exists crok_alert_install on crok_alert;
create policy crok_alert_install on crok_alert
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table crok_lan_only enable row level security;
alter table crok_lan_only force row level security;
drop policy if exists crok_lan_only_install on crok_lan_only;
create policy crok_lan_only_install on crok_lan_only
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
