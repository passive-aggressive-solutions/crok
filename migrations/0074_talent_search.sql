-- Careers resume bank, MVP step 3: employer talent search in /recruit.
-- recruit.talent_search permission: Recruit Admins always have it; an admin can grant it to
-- Hiring Managers (talent_search_grant). Interviewers never get it.
-- talent_audit logs every search and every profile view (who, which shop, what, watermark);
-- view rate limits are counted from it. Additive and idempotent.

create table if not exists talent_search_grant (
  shop_id text not null,
  employee_id integer not null,
  granted_by integer,
  created_at timestamptz not null default now(),
  primary key (shop_id, employee_id)
);

create table if not exists talent_audit (
  id bigserial primary key,
  shop_id text not null,
  employee_id integer not null,
  action text not null check (action in ('search', 'view', 'denied')),
  seeker_id text references seeker_user ("id") on delete set null,
  query jsonb not null default '{}'::jsonb,
  watermark text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists talent_audit_emp_idx on talent_audit (employee_id, action, created_at desc);
create index if not exists talent_audit_shop_idx on talent_audit (shop_id, action, created_at desc);
create index if not exists talent_audit_seeker_idx on talent_audit (seeker_id, created_at desc);
