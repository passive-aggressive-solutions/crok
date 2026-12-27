-- Shop-wide TOTP (Aegis / Graphene). Session cookie boss_mfa after a good code.
create table if not exists shop_mfa (
  user_id text primary key,
  secret text not null,
  enabled boolean not null default false,
  fails int not null default 0,
  locked_until timestamptz,
  enrolled_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists shop_mfa_ok (
  token text primary key,
  user_id text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists shop_mfa_ok_user_idx on shop_mfa_ok (user_id);
create index if not exists shop_mfa_ok_exp_idx on shop_mfa_ok (expires_at);

-- Local vault: files stay on shop storage. Check-out is a lock, not a copy.
create table if not exists vault_files (
  id serial primary key,
  user_id text not null,
  created_by text not null,
  updated_by text not null,
  filename text not null,
  content_type text not null default 'application/octet-stream',
  size int not null default 0,
  data bytea,
  job_ref text not null default '',
  note text not null default '',
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists vault_files_updated_idx on vault_files (updated_at desc);
create index if not exists vault_files_user_idx on vault_files (updated_by, updated_at);
