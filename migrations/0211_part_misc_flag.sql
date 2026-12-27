-- Per-part miscellaneous flag.
-- A vendor or catalog part starts on. An in-house assembly starts off.
-- A child of an assembly is its own part and keeps its own flag.
-- line_items.misc_base is the per-unit dollars the allowance uses when that
-- is not the line unit price: the sum of qty x unit price of children whose
-- flag is on. Null means the line unit price.
-- A new misc_pct is 4.5% (0.045). Rates already stored on an estimate stay.
-- A shop print default that is still 0 moves to 4.5% so the next estimate
-- starts there. 0156 is reserved. 0178 is unused. 0210 is the cost blocks.

alter table parts add column if not exists misc_applies boolean not null default true;
alter table line_items add column if not exists misc_base double precision;

alter table projects alter column misc_pct set default 0.045;
alter table print_prefs alter column misc_pct set default 0.045;

update parts
   set misc_applies = false
 where coalesce(is_assembly, false) = true
   and misc_applies = true;

update print_prefs
   set misc_pct = 0.045
 where misc_pct = 0;

create table if not exists misc_flag_audit (
  id bigserial primary key,
  shop_id text not null,
  actor_id text not null,
  target text not null,
  target_id integer not null,
  old_value boolean,
  new_value boolean not null,
  created_at timestamptz not null default now(),
  constraint misc_flag_audit_target_chk check (target in ('part', 'line'))
);

create index if not exists misc_flag_audit_shop_idx
  on misc_flag_audit (shop_id, created_at, id);

create or replace function parts_misc_applies_assembly()
returns trigger
language plpgsql
as $$
begin
  if coalesce(new.is_assembly, false) then
    new.misc_applies := false;
  end if;
  return new;
end;
$$;

drop trigger if exists parts_misc_applies_assembly on parts;
create trigger parts_misc_applies_assembly
  before insert on parts
  for each row
  execute function parts_misc_applies_assembly();
