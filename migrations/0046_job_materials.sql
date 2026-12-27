-- Job materials, cost codes and purchasing.
--   job_estimate_lines: the estimate copy a job opened from (read-only, enforced by triggers).
--   job_materials: lines the job works from, each on one of the job's cost codes, traceable to an
--     estimate line (or an assembly member), or added from the catalog.
--   purchase_requests: material lines go out as a request; the job's PM (or an owner/admin)
--     approves; Purchasing marks ordered and received.
-- A line can only be requested on a real cost code (not the job's TBD default, #56): checked on
-- the server and by crok_assert_purchasable below. Additive only; applied once by scripts/migrate.mjs
-- or on first request in production.

-- field_jobs is created on demand by src/lib/field-jobs.ts; make sure it exists before altering.
create table if not exists field_jobs (
  id serial primary key,
  user_id text not null,
  number text not null,
  name text not null,
  client text not null default '',
  industry text not null default 'General',
  source_ref text not null default '',
  source_rev int not null default 0,
  snapshot text not null default '{}',
  created_at timestamptz not null default now()
);
alter table field_jobs add column if not exists pm_employee_id int;
alter table field_jobs add column if not exists source_project_id int;

-- Link each job to its estimate record by id (until now only by number).
update field_jobs f set source_project_id = p.id
  from projects p
 where f.source_project_id is null and f.source_ref <> '' and p.number = f.source_ref and p.user_id = f.user_id;

create table if not exists job_estimate_lines (
  id serial primary key,
  field_job_id int not null references field_jobs(id) on delete cascade,
  line_no int not null,
  section text not null default 'Material',
  part_number text not null default '',
  description text not null default '',
  qty double precision not null default 0,
  unit text not null default 'ea',
  unit_cost double precision not null default 0,
  part_id int,
  is_assembly boolean not null default false,
  members jsonb not null default '[]',
  source_project_id int,
  source_rev int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists job_estimate_lines_job_line_uq on job_estimate_lines (field_job_id, line_no);

-- Read-only: no updates ever; deletes only when the job itself is being deleted (cascade).
create or replace function crok_estimate_lines_readonly() returns trigger language plpgsql as $f$
begin
  if tg_op = 'UPDATE' then
    raise exception 'The estimate copy on a job is read-only. Copy lines into job material instead.';
  end if;
  if exists (select 1 from field_jobs where id = old.field_job_id) then
    raise exception 'The estimate copy on a job is read-only. Copy lines into job material instead.';
  end if;
  return old;
end
$f$;
drop trigger if exists job_estimate_lines_readonly on job_estimate_lines;
create trigger job_estimate_lines_readonly before update or delete on job_estimate_lines
  for each row execute function crok_estimate_lines_readonly();

create table if not exists purchase_requests (
  id serial primary key,
  field_job_id int not null references field_jobs(id) on delete restrict,
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'ordered', 'received')),
  note text not null default '',
  requested_by text not null,
  requested_at timestamptz not null default now(),
  approved_by text,
  approved_at timestamptz,
  rejected_by text,
  rejected_at timestamptz,
  reject_reason text not null default '',
  ordered_by text,
  ordered_at timestamptz,
  order_ref text not null default '',
  vendor text not null default '',
  received_by text,
  received_at timestamptz
);
create index if not exists purchase_requests_job_idx on purchase_requests (field_job_id, status);
create index if not exists purchase_requests_status_idx on purchase_requests (status);

create table if not exists job_materials (
  id serial primary key,
  field_job_id int not null references field_jobs(id) on delete cascade,
  part_id int,
  part_number text not null default '',
  description text not null check (char_length(description) between 1 and 300),
  unit text not null default 'ea',
  qty double precision not null check (qty > 0),
  unit_cost double precision not null default 0,
  cost_code_id int not null references job_cost_codes(id) on delete restrict,
  cost_code text not null default '',
  source_line_id int references job_estimate_lines(id) on delete set null,
  source_member_part_id int,
  note text not null default '',
  status text not null default 'draft' check (status in ('draft', 'requested', 'approved', 'ordered', 'received')),
  request_id int references purchase_requests(id) on delete set null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'draft') = (request_id is null))
);
create index if not exists job_materials_job_idx on job_materials (field_job_id, id);
create index if not exists job_materials_request_idx on job_materials (request_id) where request_id is not null;

-- Every material line sits on one of its own job's cost codes; anything past draft needs a real one.
create or replace function crok_assert_purchasable() returns trigger language plpgsql as $f$
declare
  c record;
begin
  select field_job_id, coalesce((to_jsonb(j) ->> 'is_default')::boolean, false) as is_default, active
    into c from job_cost_codes j where j.id = new.cost_code_id;
  if c is null or c.field_job_id <> new.field_job_id then
    raise exception 'That cost code is not on this job.';
  end if;
  -- Checked when a line leaves draft or changes code, so archiving a code later does not block receiving.
  if new.status <> 'draft' and (c.is_default or not c.active)
     and (tg_op = 'INSERT' or old.status = 'draft' or old.cost_code_id <> new.cost_code_id) then
    raise exception 'Pick a real cost code (not TBD) before requesting this material.';
  end if;
  return new;
end
$f$;
drop trigger if exists job_materials_purchasable on job_materials;
create trigger job_materials_purchasable before insert or update on job_materials
  for each row execute function crok_assert_purchasable();

-- Receipts can point at the job material line they paid for.
alter table expense_items add column if not exists job_material_id int;

-- Backfill: every existing job gets its estimate copy from field_jobs.snapshot (skips samples and
-- unreadable snapshots). Assembly contents are copied from the current catalog.
do $$
declare
  j record;
  snap jsonb;
begin
  for j in select f.id, f.user_id, f.snapshot, f.source_project_id, f.source_rev from field_jobs f
            where not exists (select 1 from job_estimate_lines l where l.field_job_id = f.id) loop
    begin
      snap := j.snapshot::jsonb;
    exception when others then
      continue;
    end;
    if jsonb_typeof(snap -> 'items') <> 'array' then
      continue;
    end if;
    insert into job_estimate_lines (field_job_id, line_no, section, part_number, description, qty, unit, unit_cost,
                                    part_id, is_assembly, members, source_project_id, source_rev)
    select j.id, it.n::int,
           coalesce(it.v ->> 'section', 'Material'),
           coalesce(it.v ->> 'partNumber', ''),
           coalesce(it.v ->> 'description', ''),
           coalesce((it.v ->> 'qty')::double precision, 0),
           coalesce(it.v ->> 'unit', 'ea'),
           coalesce((it.v ->> 'unitCost')::double precision, 0),
           p.id, coalesce(p.is_assembly, false),
           coalesce((select jsonb_agg(jsonb_build_object('partId', c.id, 'partNumber', c.part_number, 'description', c.description,
                                                        'unit', coalesce(nullif(c.uom, ''), c.unit), 'unitCost', c.unit_cost, 'qty', m.qty)
                                      order by m.id)
                       from assembly_members m join parts c on c.id = m.component_id
                      where p.is_assembly and m.assembly_id = p.id), '[]'::jsonb),
           j.source_project_id, j.source_rev
      from jsonb_array_elements(snap -> 'items') with ordinality as it(v, n)
      left join parts p on p.user_id = j.user_id and p.part_number <> '' and p.part_number = it.v ->> 'partNumber';
  end loop;
end $$;
