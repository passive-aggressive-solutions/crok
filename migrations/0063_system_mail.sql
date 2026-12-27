-- Installer phase 0: core system mail (SMTP) settings, independent of the optional Mail and
-- Recruit modules. One row per shop. The password is stored AES-256-GCM sealed (never plain)
-- and is never sent back to the browser. Empty table = env fallback (SYSTEM_SMTP_*), so
-- existing installs are unchanged. Additive and idempotent. Nothing is dropped.

create table if not exists system_mail_settings (
  shop_id text primary key,
  preset text not null default 'custom',
  host text not null default '',
  port integer not null default 587 check (port between 1 and 65535),
  username text not null default '',
  password_sealed text not null default '',
  from_address text not null default '',
  enabled boolean not null default false,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_message text not null default ''
);
