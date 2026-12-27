-- UL programs, component approvals, the SCCR worksheet, and label stock.
-- Many programs. The shop's first program is UL 508A, seeded when the desk opens.
-- A UL work order stores its program on work_orders.ul_program_id.
-- 0246 stays with the unmerged module API. 0247 is work orders. 0248 is the kit.
-- 0249 is routing. This file is 0250.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0250_ul_program.sql. crok migrate does not run it.
-- High risk: new tables, and one nullable column on work_orders.
-- Time and payroll columns are not touched.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists ul_programs (
  id bigserial primary key,
  shop_id text not null,
  code text not null,
  name text not null,
  active boolean not null default true,
  notes text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ul_programs_code_chk check (char_length(code) between 1 and 12),
  constraint ul_programs_name_chk check (char_length(btrim(name)) between 1 and 80),
  constraint ul_programs_code_uq unique (shop_id, code)
);

create index if not exists ul_programs_shop_idx on ul_programs (shop_id, code);

create table if not exists ul_program_checks (
  id bigserial primary key,
  shop_id text not null,
  program_id bigint not null references ul_programs(id) on delete cascade,
  code text not null,
  label text not null,
  kind text not null,
  sort_order int not null default 0,
  constraint ul_program_checks_kind_chk check (kind in ('components', 'sccr', 'sign')),
  constraint ul_program_checks_code_chk check (char_length(code) between 1 and 40),
  constraint ul_program_checks_label_chk check (char_length(btrim(label)) between 1 and 80),
  constraint ul_program_checks_code_uq unique (program_id, code)
);

create index if not exists ul_program_checks_program_idx on ul_program_checks (program_id, sort_order);

create table if not exists ul_authorizations (
  shop_id text not null,
  user_id text not null,
  authorized boolean not null,
  note text not null default '',
  set_by text not null default '',
  set_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);

create table if not exists ul_authorization_events (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  authorized boolean not null,
  note text not null default '',
  actor text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists ul_authorization_events_user_idx
  on ul_authorization_events (shop_id, user_id, id);

create table if not exists ul_component_approvals (
  id bigserial primary key,
  shop_id text not null,
  program_id bigint not null references ul_programs(id) on delete cascade,
  part_number text not null,
  description text not null default '',
  manufacturer text not null default '',
  file_ref text not null default '',
  listing_ref text not null default '',
  status text not null default 'approved',
  notes text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ul_component_approvals_status_chk check (status in ('approved', 'revoked')),
  constraint ul_component_approvals_part_chk check (char_length(part_number) between 1 and 80),
  constraint ul_component_approvals_part_uq unique (shop_id, program_id, part_number)
);

create index if not exists ul_component_approvals_program_idx
  on ul_component_approvals (shop_id, program_id, part_number);

create table if not exists ul_sccr_sheets (
  id bigserial primary key,
  shop_id text not null,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  program_id bigint references ul_programs(id) on delete set null,
  voltage numeric(8,1),
  available_ka numeric(12,3),
  main_ka numeric(12,3),
  main_part text not null default '',
  branch_ka numeric(12,3),
  branch_part text not null default '',
  let_through_ka numeric(12,3),
  result_ka numeric(12,3),
  notes text not null default '',
  prepared_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ul_sccr_sheets_order_uq unique (work_order_id)
);

create index if not exists ul_sccr_sheets_shop_idx on ul_sccr_sheets (shop_id, work_order_id);

create table if not exists ul_signoffs (
  id bigserial primary key,
  shop_id text not null,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  code text not null,
  signed_by text not null,
  note text not null default '',
  signed_at timestamptz not null default now(),
  constraint ul_signoffs_code_chk check (char_length(code) between 1 and 40),
  constraint ul_signoffs_code_uq unique (work_order_id, code)
);

create index if not exists ul_signoffs_order_idx on ul_signoffs (shop_id, work_order_id);

create table if not exists ul_label_ranges (
  id bigserial primary key,
  shop_id text not null,
  program_id bigint not null references ul_programs(id) on delete restrict,
  prefix text not null,
  serial_start bigint not null,
  serial_end bigint not null,
  note text not null default '',
  received_by text not null default '',
  received_at timestamptz not null default now(),
  constraint ul_label_ranges_prefix_chk check (char_length(prefix) between 1 and 12),
  constraint ul_label_ranges_span_chk check (serial_end >= serial_start and serial_end - serial_start < 200)
);

create index if not exists ul_label_ranges_shop_idx on ul_label_ranges (shop_id, id);

create table if not exists ul_labels (
  id bigserial primary key,
  shop_id text not null,
  range_id bigint references ul_label_ranges(id) on delete set null,
  program_id bigint references ul_programs(id) on delete set null,
  serial text not null,
  status text not null default 'stock',
  work_order_id bigint references work_orders(id) on delete set null,
  panel text not null default '',
  issued_by text not null default '',
  issued_at timestamptz,
  voided_by text not null default '',
  voided_at timestamptz,
  void_reason text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ul_labels_status_chk check (status in ('stock', 'issued', 'void')),
  constraint ul_labels_serial_chk check (char_length(serial) between 1 and 40),
  constraint ul_labels_serial_uq unique (shop_id, serial),
  constraint ul_labels_issue_chk check (
    status <> 'issued' or (work_order_id is not null and char_length(btrim(panel)) > 0)
  ),
  constraint ul_labels_void_chk check (status <> 'void' or char_length(btrim(void_reason)) > 0)
);

create index if not exists ul_labels_status_idx on ul_labels (shop_id, status, serial);

create table if not exists ul_label_events (
  id bigserial primary key,
  shop_id text not null,
  label_id bigint references ul_labels(id) on delete set null,
  serial text not null,
  action text not null,
  actor text not null default '',
  work_order_id bigint,
  panel text not null default '',
  reason text not null default '',
  created_at timestamptz not null default now(),
  constraint ul_label_events_action_chk check (action in ('receive', 'issue', 'void', 'delete'))
);

create index if not exists ul_label_events_serial_idx on ul_label_events (shop_id, serial, id);

alter table work_orders add column if not exists ul_program_id bigint;

do $$
begin
  if to_regclass('public.ul_programs') is not null then
    alter table work_orders drop constraint if exists work_orders_ul_program_fk;
    alter table work_orders
      add constraint work_orders_ul_program_fk
      foreign key (ul_program_id) references ul_programs(id) on delete set null;
  end if;
end $$;

create index if not exists work_orders_ul_program_idx
  on work_orders (ul_program_id) where ul_program_id is not null;
