-- Purchasing fulfills approved orders. Approval rules live on approval_settings.
-- Idempotent. Existing requests stay: requested still waits on the approver,
-- approved and ordered stay open for Purchasing, rejected stays rejected.
-- A request already marked received was the old end of the line, so it closes.

do $lock$
begin
  execute 'set local lock_timeout = ''4s''';
exception when others then
  perform set_config('lock_timeout', '4s', false);
end
$lock$;

alter table purchase_requests drop constraint if exists purchase_requests_status_check;
alter table purchase_requests add constraint purchase_requests_status_check
  check (status in ('requested', 'approved', 'rejected', 'quoting', 'ordered', 'partial', 'received', 'closed'));

alter table purchase_requests add column if not exists owner_user_id text;
alter table purchase_requests add column if not exists expected_on date;
alter table purchase_requests add column if not exists po_cost double precision;
alter table purchase_requests add column if not exists closed_by text;
alter table purchase_requests add column if not exists closed_at timestamptz;
alter table purchase_requests add column if not exists shop_id text;

update purchase_requests r
   set shop_id = coalesce(nullif(f.shop_id, ''), f.user_id)
  from field_jobs f
 where r.field_job_id = f.id
   and coalesce(r.shop_id, '') = '';

update purchase_requests
   set owner_user_id = ordered_by
 where coalesce(owner_user_id, '') = ''
   and coalesce(ordered_by, '') <> '';

update purchase_requests
   set owner_user_id = received_by
 where coalesce(owner_user_id, '') = ''
   and coalesce(received_by, '') <> '';

update purchase_requests r
   set po_cost = s.total
  from (
    select request_id, round(sum(qty * unit_cost)::numeric, 2)::float8 as total
      from job_materials
     where request_id is not null
     group by request_id
  ) s
 where r.id = s.request_id
   and r.po_cost is null
   and r.status in ('ordered', 'received', 'partial', 'closed');

-- Old "received" meant Purchasing was finished. Close those so they are not still open work.
update purchase_requests
   set status = 'closed',
       closed_by = coalesce(nullif(closed_by, ''), nullif(received_by, ''), nullif(ordered_by, ''), ''),
       closed_at = coalesce(closed_at, received_at, ordered_at, now())
 where status = 'received'
   and closed_at is null;

create table if not exists purchase_quotes (
  id serial primary key,
  request_id int not null references purchase_requests(id) on delete cascade,
  shop_id text not null,
  vendor text not null check (char_length(btrim(vendor)) between 1 and 200),
  amount double precision not null check (amount >= 0),
  note text not null default '',
  expected_on date,
  quoted_by text not null,
  quoted_at timestamptz not null default now(),
  picked boolean not null default false
);
create index if not exists purchase_quotes_request_idx on purchase_quotes (request_id);

create table if not exists purchase_receipt_lines (
  id serial primary key,
  request_id int not null references purchase_requests(id) on delete cascade,
  shop_id text not null,
  material_id int references job_materials(id) on delete set null,
  qty double precision not null check (qty > 0),
  note text not null default '',
  received_by text not null,
  received_at timestamptz not null default now()
);
create index if not exists purchase_receipt_lines_request_idx on purchase_receipt_lines (request_id);

create table if not exists purchase_documents (
  id serial primary key,
  request_id int not null references purchase_requests(id) on delete cascade,
  shop_id text not null,
  filename text not null check (char_length(btrim(filename)) between 1 and 300),
  note text not null default '',
  content bytea,
  stored_by text not null,
  stored_at timestamptz not null default now()
);
create index if not exists purchase_documents_request_idx on purchase_documents (request_id);

-- Defaults match the rules already in use. People are not named here.
-- Timesheets and receipts: the person's supervisor, or an owner or admin.
-- Purchases: the job's Project Manager, or an owner or admin.
-- Estimate bands stay on estimate_bands (migration 0078).
alter table approval_settings add column if not exists timesheet_levels jsonb not null
  default '[{"from":0,"roles":["admin","owner"],"supervisor":true,"pm":false}]'::jsonb;
alter table approval_settings add column if not exists receipt_levels jsonb not null
  default '[{"from":0,"roles":["admin","owner"],"supervisor":true,"pm":false}]'::jsonb;
alter table approval_settings add column if not exists purchase_levels jsonb not null
  default '[{"from":0,"roles":["admin","owner"],"supervisor":false,"pm":true}]'::jsonb;
