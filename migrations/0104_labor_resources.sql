-- Labor & Resources (people on jobs).
--
-- resource_kind is a row in resource_kinds, not a hard-coded list on the
-- assignment. v1 inserts 'person' only. Equipment and vehicles are a new kind
-- plus a nullable reference column later. Dates, shop, job, allocation, and
-- the assignment row stay as they are.
--
-- A person assignment points at employees. The check below requires
-- employee_id only when the kind is person, so a later kind can leave it null.
--
-- is_test is copied from the field job when the app writes a row (same idea as
-- job_cost_codes). This file does not insert assignments, and it does not
-- write rows for any real shop.
--
-- Shop capacity (which weekdays count, and hours per day) lives on
-- time_shop_settings with the other shop time settings. Default is Monday
-- through Friday, 8 hours. Holidays are not in this change.
--
-- Safe to run again. Existing labor grants and capacity values are left alone.

create table if not exists resource_kinds (
  kind text primary key,
  label text not null
);

insert into resource_kinds (kind, label) values ('person', 'Person')
on conflict (kind) do nothing;

create table if not exists time_shop_settings (
  shop_id text primary key,
  weekend_ot boolean not null default false
);

alter table time_shop_settings add column if not exists labor_day_hours numeric(4,2) not null default 8;
alter table time_shop_settings add column if not exists labor_weekdays text not null default '1,2,3,4,5';

create table if not exists resource_assignments (
  id serial primary key,
  shop_id text not null,
  resource_kind text not null default 'person' references resource_kinds (kind),
  employee_id int references employees (id) on delete cascade,
  field_job_id int not null references field_jobs (id) on delete cascade,
  cost_code_id int references job_cost_codes (id) on delete set null,
  start_date date not null,
  end_date date not null,
  allocation_pct smallint not null default 100,
  note text not null default '',
  is_test boolean not null default false,
  created_by text not null default '',
  updated_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists resource_assignments_shop_person_idx
  on resource_assignments (shop_id, employee_id, start_date, end_date);
create index if not exists resource_assignments_shop_job_idx
  on resource_assignments (shop_id, field_job_id, start_date, end_date);

do $$
begin
  alter table resource_assignments add constraint resource_assignments_person_chk
    check (resource_kind <> 'person' or employee_id is not null);
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table resource_assignments add constraint resource_assignments_dates_chk
    check (end_date >= start_date);
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table resource_assignments add constraint resource_assignments_alloc_chk
    check (allocation_pct >= 1 and allocation_pct <= 100);
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table resource_assignments add constraint resource_assignments_note_chk
    check (char_length(note) <= 500);
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table time_shop_settings add constraint time_shop_settings_labor_hours_chk
    check (labor_day_hours > 0 and labor_day_hours <= 24);
exception when duplicate_object then null;
end $$;

-- Open the module for people already on a shop. Missing row only.
-- A grant someone already set is not changed.
insert into employee_access (employee_id, module_id, access)
select e.id, 'labor',
  case
    when lower(trim(e.role)) in ('owner', 'developer') then 'admin'
    when lower(trim(e.role)) in ('admin', 'project_manager', 'project manager', 'project-manager', 'pm', 'supervisor') then 'edit'
    else 'view'
  end
from employees e
where not exists (
  select 1 from employee_access a
  where a.employee_id = e.id and a.module_id = 'labor'
);

-- Role defaults saved before this module existed hide the tab (a missing key
-- reads as none). Add labor only when the key is absent.
-- shop_roles is created by the app, not by an earlier migration, so a fresh
-- database skips this. One unparseable defaults value must not abort the run.
do $$
declare
  role_row record;
  j jsonb;
  level text;
begin
  if to_regclass('public.shop_roles') is null then
    return;
  end if;
  for role_row in select shop_id, slug, label, defaults from shop_roles loop
    begin
      j := coalesce(nullif(role_row.defaults, ''), '{}')::jsonb;
      if jsonb_typeof(j) = 'object' and not (j ? 'labor') then
        level := case
          when role_row.slug in ('owner', 'developer') then 'admin'
          when role_row.slug in ('admin', 'project_manager', 'supervisor')
            or lower(coalesce(role_row.label, '')) in ('project manager', 'pm', 'supervisor') then 'edit'
          else 'view'
        end;
        update shop_roles
           set defaults = (j || jsonb_build_object('labor', level))::text
         where shop_id = role_row.shop_id and slug = role_row.slug;
      end if;
    exception when others then
      null;
    end;
  end loop;
end $$;
