-- Stop two saves from putting the same person on the same job twice.
--
-- The app used to look for an overlap, then insert. Those are two statements,
-- so concurrent saves could both see "none" and both insert. This file does
-- not delete or rewrite any assignment. Overlapping rows already stored stay.
-- The notice below is the count of those pairs.
--
-- Every new person insert or date change takes a transaction lock on
-- shop + person + job, then refuses an overlap. When btree_gist is available
-- and that count is zero, an exclusion constraint says the same thing again.
-- A database that already has an overlap keeps those rows and skips the
-- constraint; the trigger still blocks a new one. Running this again changes
-- nothing further. No operator step.

create or replace function resource_assignments_lock_overlap()
returns trigger
language plpgsql
as $$
begin
  if new.resource_kind is distinct from 'person' or new.employee_id is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(
    hashtext('resource_assignments:' || new.shop_id),
    hashtext(new.employee_id::text || ':' || new.field_job_id::text)
  );
  if exists (
    select 1
      from resource_assignments a
     where a.shop_id = new.shop_id
       and a.resource_kind = 'person'
       and a.employee_id = new.employee_id
       and a.field_job_id = new.field_job_id
       and a.id is distinct from new.id
       and a.start_date <= new.end_date
       and a.end_date >= new.start_date
  ) then
    raise exception 'That person is already on this job for those dates.'
      using errcode = '23505', constraint = 'resource_assignments_overlap';
  end if;
  return new;
end;
$$;

do $$
declare
  overlap_pairs int := 0;
begin
  if to_regclass('public.resource_assignments') is null then
    return;
  end if;

  drop trigger if exists resource_assignments_overlap_trg on resource_assignments;
  create trigger resource_assignments_overlap_trg
    before insert or update of employee_id, field_job_id, start_date, end_date, resource_kind, shop_id
    on resource_assignments
    for each row
    execute function resource_assignments_lock_overlap();

  select count(*)::int into overlap_pairs
    from resource_assignments a
    join resource_assignments b
      on a.id < b.id
     and a.shop_id = b.shop_id
     and a.resource_kind = 'person'
     and b.resource_kind = 'person'
     and a.employee_id = b.employee_id
     and a.field_job_id = b.field_job_id
     and a.start_date <= b.end_date
     and b.start_date <= a.end_date;
  raise notice 'labor assignment overlap pairs left in place: %', overlap_pairs;

  if overlap_pairs > 0 then
    raise notice 'resource_assignments_no_overlap skipped; existing overlapping rows were kept.';
    return;
  end if;

  begin
    create extension if not exists btree_gist;
  exception
    when others then
      raise notice 'btree_gist not available (%). The assignment trigger still blocks a new overlap.', sqlerrm;
      return;
  end;

  if not exists (
    select 1 from pg_constraint where conname = 'resource_assignments_no_overlap'
  ) then
    alter table resource_assignments
      add constraint resource_assignments_no_overlap
      exclude using gist (
        shop_id with =,
        employee_id with =,
        field_job_id with =,
        daterange(start_date, end_date, '[]') with &&
      )
      where (resource_kind = 'person');
  end if;
end
$$;
