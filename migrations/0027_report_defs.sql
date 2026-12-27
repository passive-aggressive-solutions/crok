-- Saved report definitions for /reports.
-- Standard reports live in code (src/lib/report-spec.ts) and are never stored here;
-- a row exists only when someone saves a report or uses "Save as" on a standard one.
--   scope 'user': private to owner_user_id.
--   scope 'shop': shared with everyone in shop_id (owner/admin to create, edit, delete).
-- spec is the validated ReportSpec JSON; the dataset column mirrors spec.dataset for listing.
create table if not exists report_defs (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  owner_user_id text not null,
  scope text not null default 'user' check (scope in ('user', 'shop')),
  name text not null,
  dataset text not null,
  spec jsonb not null default '{}'::jsonb,
  base_standard_id text,
  created_by text not null,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists report_defs_shop_scope_idx on report_defs (shop_id, scope);
create index if not exists report_defs_owner_idx on report_defs (owner_user_id, scope);
