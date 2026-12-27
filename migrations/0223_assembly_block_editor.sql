-- Blocks edited in the catalog can be locked or marked manual.
-- Sheet sync leaves both alone. A manual sub-part stays on the assembly.
-- sort_order is the kit order inside a block.
-- 0156 is reserved. 0178 is unused. 0222 is proposal section notes.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $$
begin
  if to_regclass('public.assembly_blocks') is null then
    return;
  end if;
  if to_regclass('public.assembly_members') is null then
    return;
  end if;
  alter table assembly_blocks add column if not exists locked boolean not null default false;
  alter table assembly_blocks add column if not exists manual boolean not null default false;
  alter table assembly_members add column if not exists manual boolean not null default false;
  alter table assembly_members add column if not exists sort_order int not null default 0;
end $$;
