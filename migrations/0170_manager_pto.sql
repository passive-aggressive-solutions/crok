-- Is manager, and paid time off.
-- Nobody is marked a manager here. The owner sets that on People after deploy.
-- PTO hours start at 0. Approved vacation is a black bar on Labor & Resources.
-- 0156 is reserved and unused. This file is 0170.
-- Additive only. Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '2s';

alter table employees add column if not exists is_manager boolean not null default false;

alter table employees add column if not exists pto_hours numeric(8, 2) not null default 0;

do $$
begin
  alter table employees add constraint employees_pto_hours_chk
    check (pto_hours >= 0 and pto_hours <= 10000);
exception when duplicate_object then null;
end $$;

create table if not exists pto_requests (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  employee_id int not null,
  start_date date not null,
  end_date date not null,
  hours numeric(8, 2) not null,
  status text not null default 'pending',
  note text not null default '',
  decided_by text,
  decided_at timestamptz,
  deny_reason text not null default '',
  created_at timestamptz not null default now(),
  constraint pto_requests_status_chk check (status in ('pending', 'approved', 'denied')),
  constraint pto_requests_dates_chk check (end_date >= start_date),
  constraint pto_requests_hours_chk check (hours > 0 and hours <= 10000),
  constraint pto_requests_note_chk check (char_length(note) <= 500),
  constraint pto_requests_reason_chk check (char_length(deny_reason) <= 500)
);

create index if not exists pto_requests_shop_status_idx on pto_requests (shop_id, status, start_date);

create index if not exists pto_requests_user_idx on pto_requests (shop_id, user_id, start_date);
