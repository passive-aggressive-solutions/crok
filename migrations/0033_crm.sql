-- CRM v1: accounts (clients), contacts, opportunities (pipeline tied to estimates), activities and follow-ups.
-- Same SQL as src/lib/crm-schema.ts (CRM_SCHEMA_SQL); crm-core.test.ts checks they match.
-- Additive only: new crm_* tables and idempotent upgrades of them. Demo rows are never inserted here.
create table if not exists crm_accounts (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 200),
  kind text not null default 'prospect'
    check (kind in ('prospect', 'customer', 'gc', 'owner', 'engineer', 'partner', 'other')),
  industry text not null default '',
  phone text not null default '',
  website text not null default '',
  address text not null default '',
  notes text not null default '',
  client_ref text not null default '',
  is_demo boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_accounts_shop_idx on crm_accounts (shop_id, name);

create table if not exists crm_contacts (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  account_id uuid not null references crm_accounts (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  title text not null default '',
  role text not null default '',
  mobile text not null default '',
  sort_order double precision not null default 0,
  email text not null default '',
  phone text not null default '',
  notes text not null default '',
  is_demo boolean not null default false,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_contacts_account_idx on crm_contacts (shop_id, account_id);

create table if not exists crm_opportunities (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  account_id uuid not null references crm_accounts (id) on delete cascade,
  contact_id uuid references crm_contacts (id) on delete set null,
  name text not null check (char_length(name) between 1 and 200),
  stage text not null default 'lead'
    constraint crm_opportunities_stage_check check (stage in ('lead', 'quoted', 'won', 'lost')),
  amount double precision not null default 0 check (amount >= 0),
  probability int check (probability between 0 and 100),
  close_date date,
  trade text not null default '',
  source text not null default '',
  close_reason text not null default '',
  close_note text not null default '',
  job_number text not null default '',
  position double precision not null default 0,
  owner_user_id text not null,
  owner_name text not null default '',
  is_demo boolean not null default false,
  stage_changed_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_opps_shop_stage_idx on crm_opportunities (shop_id, stage, updated_at desc);
create index if not exists crm_opps_account_idx on crm_opportunities (shop_id, account_id);

create table if not exists crm_activities (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null,
  account_id uuid not null references crm_accounts (id) on delete cascade,
  opportunity_id uuid references crm_opportunities (id) on delete cascade,
  contact_id uuid references crm_contacts (id) on delete set null,
  kind text not null check (kind in ('note', 'call', 'meeting', 'task', 'stage')),
  body text not null check (char_length(body) between 1 and 4000),
  due_at timestamptz,
  done_at timestamptz,
  assigned_user_id text not null default '',
  assigned_name text not null default '',
  sort_order double precision not null default 0,
  author_user_id text not null,
  author_name text not null default '',
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists crm_acts_opp_idx on crm_activities (shop_id, opportunity_id, created_at desc);
create index if not exists crm_acts_account_idx on crm_activities (shop_id, account_id, created_at desc);
create index if not exists crm_acts_due_idx on crm_activities (shop_id, assigned_user_id, due_at) where kind = 'task' and done_at is null;

-- v1 upgrade for databases that already have the first CRM draft tables. Each step is a no-op when already applied.
alter table crm_contacts add column if not exists role text not null default '';
alter table crm_contacts add column if not exists mobile text not null default '';
alter table crm_contacts add column if not exists sort_order double precision not null default 0;
alter table crm_opportunities add column if not exists position double precision not null default 0;
alter table crm_activities add column if not exists assigned_name text not null default '';
alter table crm_activities add column if not exists sort_order double precision not null default 0;
do $crm$ begin if exists (select 1 from pg_constraint where conname = 'crm_opportunities_stage_check' and pg_get_constraintdef(oid) not like '%quoted%') then alter table crm_opportunities drop constraint crm_opportunities_stage_check; update crm_opportunities set stage = case when stage in ('qualified') then 'lead' when stage in ('bid', 'negotiation') then 'quoted' else stage end; alter table crm_opportunities add constraint crm_opportunities_stage_check check (stage in ('lead', 'quoted', 'won', 'lost')); end if; end $crm$;
create index if not exists crm_contacts_order_idx on crm_contacts (shop_id, account_id, sort_order);
