-- Coder autonomy levels and owner approval categories (Diagnostics > Deploys > Approvals > Coder autonomy).
-- coder_autonomy_settings: one row per company (company.shop_id), plus the install default row '*'.
--   level 0 = suggest only, 1 = open a pull request (the coder's behavior before this), 2 = pull request and a
--   staging deploy request. No level lets the coder deploy to production.
--   owner_categories lists change categories (schema, auth, packaging, ui) that always need the owner approval
--   from 0280 before merge.
--   With no rows the coder keeps working exactly as before: level 1, no categories flagged.
-- coder_jobs gains the level and categories the job was queued with (the lower of the company level and the
--   queuing person's role ceiling), and the company it was queued for. A job row with a null level runs at level 1.
-- Every settings change spends a coder.autonomy step-up grant made with a passkey, and stores the method.
--
-- Additive only: one new install-wide table and three new nullable or defaulted columns on coder_jobs.
-- No existing row changes meaning. Rows never expire.
-- Row security on the new table is forced with the install policy (crok.install_scope = 'on'), like 0280.
--
-- Down path: migrations/down/0281_coder_autonomy.sql. crok migrate does not run it.
-- Low risk: nothing reads the new table until the owner saves a setting.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists coder_autonomy_settings (
  company_key text primary key,
  level smallint not null default 1,
  owner_categories text[] not null default '{}',
  updated_by text not null default '',
  updated_email text not null default '',
  method text not null default 'passkey',
  updated_at timestamptz not null default now(),
  constraint coder_autonomy_settings_level_chk check (level between 0 and 2),
  constraint coder_autonomy_settings_key_chk check (company_key = '*' or company_key ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  constraint coder_autonomy_settings_cats_chk check (owner_categories <@ array['schema', 'auth', 'packaging', 'ui']::text[]),
  constraint coder_autonomy_settings_method_chk check (method in ('passkey', 'email', 'totp'))
);

alter table coder_autonomy_settings enable row level security;
alter table coder_autonomy_settings force row level security;
drop policy if exists coder_autonomy_settings_install on coder_autonomy_settings;
create policy coder_autonomy_settings_install on coder_autonomy_settings
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table coder_jobs add column if not exists autonomy_level smallint;
alter table coder_jobs add column if not exists owner_categories text[] not null default '{}';
alter table coder_jobs add column if not exists shop_id text not null default '';

do $$ begin
  alter table coder_jobs
    add constraint coder_jobs_autonomy_level_chk
    check (autonomy_level is null or autonomy_level between 0 and 2);
exception when duplicate_object then null;
end $$;
