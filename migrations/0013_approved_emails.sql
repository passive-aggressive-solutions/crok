-- Shop sign-in allowlist. Only these emails may create an account or sign in.
create table if not exists approved_emails (
  email text primary key,
  name text not null default '',
  created_at timestamptz not null default now()
);
