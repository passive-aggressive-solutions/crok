-- QC templates, checks on a work order, and nonconformance reports.
-- A shop's first template is the UL 508A final inspection, seeded when the desk opens.
-- Required QC on a UL work order is a release sign-off. The inspector is UL-authorized
-- when that template says so.
-- 0246 stays with the unmerged module API. 0247 is work orders. 0248 is the kit.
-- 0249 is routing. 0250 is the UL program. This file is 0251.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0251_qc_ncr.sql. crok migrate does not run it.
-- Medium risk: new tables only. Time and payroll columns are not touched.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists qc_templates (
  id bigserial primary key,
  shop_id text not null,
  name text not null,
  notes text not null default '',
  kind text not null default 'general',
  required_for_ul boolean not null default false,
  require_ul_inspector boolean not null default false,
  active boolean not null default true,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint qc_templates_kind_chk check (kind in ('general', 'ul_508a')),
  constraint qc_templates_name_chk check (char_length(btrim(name)) between 1 and 120)
);

create unique index if not exists qc_templates_ul_kind_idx
  on qc_templates (shop_id) where kind = 'ul_508a';

create index if not exists qc_templates_shop_idx on qc_templates (shop_id, name);

create table if not exists qc_template_items (
  id bigserial primary key,
  shop_id text not null,
  template_id bigint not null references qc_templates(id) on delete cascade,
  sort_order int not null default 0,
  label text not null,
  detail text not null default '',
  required boolean not null default true,
  constraint qc_template_items_label_chk check (char_length(btrim(label)) between 1 and 160)
);

create index if not exists qc_template_items_template_idx
  on qc_template_items (template_id, sort_order, id);

create table if not exists qc_checks (
  id bigserial primary key,
  shop_id text not null,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  routing_step_id bigint references work_order_routing_steps(id) on delete set null,
  template_id bigint references qc_templates(id) on delete set null,
  template_item_id bigint references qc_template_items(id) on delete set null,
  label text not null,
  detail text not null default '',
  required boolean not null default false,
  require_ul_inspector boolean not null default false,
  result text not null default 'pending',
  notes text not null default '',
  inspector text not null default '',
  inspected_at timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint qc_checks_result_chk check (result in ('pending', 'pass', 'fail', 'na')),
  constraint qc_checks_label_chk check (char_length(btrim(label)) between 1 and 160),
  constraint qc_checks_recorded_chk check (
    result = 'pending' or (char_length(btrim(inspector)) > 0 and inspected_at is not null)
  ),
  constraint qc_checks_item_uq unique (work_order_id, template_item_id)
);

create index if not exists qc_checks_order_idx on qc_checks (shop_id, work_order_id, id);

create index if not exists qc_checks_step_idx
  on qc_checks (routing_step_id) where routing_step_id is not null;

create table if not exists qc_check_files (
  id bigserial primary key,
  shop_id text not null,
  check_id bigint not null references qc_checks(id) on delete cascade,
  filename text not null,
  content_type text not null,
  byte_size int not null,
  data bytea not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  constraint qc_check_files_size_chk check (byte_size > 0 and byte_size <= 8388608),
  constraint qc_check_files_name_chk check (char_length(filename) between 1 and 180)
);

create index if not exists qc_check_files_check_idx on qc_check_files (check_id, id);

create table if not exists ncr_pools (
  shop_id text primary key,
  next_no bigint not null default 1
);

create table if not exists ncrs (
  id bigserial primary key,
  shop_id text not null,
  number text,
  work_order_id bigint references work_orders(id) on delete set null,
  qc_check_id bigint references qc_checks(id) on delete set null,
  title text not null,
  description text not null default '',
  status text not null default 'open',
  disposition text,
  disposition_note text not null default '',
  disposition_by text not null default '',
  disposition_at timestamptz,
  raised_by text not null default '',
  raised_at timestamptz not null default now(),
  closed_by text not null default '',
  closed_at timestamptz,
  close_note text not null default '',
  approval_status text not null default 'none',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ncrs_status_chk check (status in ('open', 'dispositioned', 'closed')),
  constraint ncrs_disposition_chk check (
    disposition is null or disposition in ('use_as_is', 'rework', 'repair', 'scrap', 'return_to_vendor')
  ),
  constraint ncrs_approval_chk check (approval_status in ('none', 'pending', 'approved', 'rejected')),
  constraint ncrs_title_chk check (char_length(btrim(title)) between 1 and 160),
  constraint ncrs_closed_chk check (status <> 'closed' or approval_status = 'approved'),
  constraint ncrs_number_uq unique (shop_id, number)
);

create index if not exists ncrs_shop_idx on ncrs (shop_id, status, id);

create index if not exists ncrs_check_idx on ncrs (qc_check_id) where qc_check_id is not null;

create table if not exists ncr_visits (
  id bigserial primary key,
  shop_id text not null,
  ncr_id bigint not null references ncrs(id) on delete cascade,
  note text not null,
  visited_by text not null default '',
  visited_at timestamptz not null default now(),
  constraint ncr_visits_note_chk check (char_length(btrim(note)) between 1 and 500)
);

create index if not exists ncr_visits_ncr_idx on ncr_visits (ncr_id, id);

create table if not exists ncr_events (
  id bigserial primary key,
  shop_id text not null,
  ncr_id bigint not null references ncrs(id) on delete cascade,
  action text not null,
  actor text not null default '',
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists ncr_events_ncr_idx on ncr_events (ncr_id, id);
