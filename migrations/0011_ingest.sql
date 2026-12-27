-- Always-on ingest (EdgeKit) + digest (24GB GPU). Expense is job-level; Account is person-level.
create table if not exists ingest_devices (
  id text primary key,
  label text not null,
  role text not null,
  payload text not null default '{}',
  seen_at timestamptz
);

create table if not exists documents (
  id serial primary key,
  user_id text not null,
  scope text not null default 'job',
  project_id int references projects(id) on delete set null,
  employee_id int references employees(id) on delete set null,
  attachment_id int,
  filename text not null,
  status text not null default 'queued',
  ocr_text text not null default '',
  facts text not null default '{}',
  ingest_device text not null default '',
  digest_device text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists documents_user_idx on documents (user_id, status);
create index if not exists documents_project_idx on documents (project_id);
create index if not exists documents_employee_idx on documents (employee_id);

create table if not exists expense_items (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  document_id int references documents(id) on delete set null,
  vendor text not null default '',
  amount double precision not null default 0,
  spent_on date,
  cost_code text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists expense_items_user_idx on expense_items (user_id);
create index if not exists expense_items_project_idx on expense_items (project_id);

create table if not exists account_items (
  id serial primary key,
  user_id text not null,
  employee_id int references employees(id) on delete set null,
  document_id int references documents(id) on delete set null,
  person_name text not null default '',
  category text not null default 'reimbursement',
  amount double precision not null default 0,
  spent_on date,
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists account_items_user_idx on account_items (user_id);
create index if not exists account_items_employee_idx on account_items (employee_id);
