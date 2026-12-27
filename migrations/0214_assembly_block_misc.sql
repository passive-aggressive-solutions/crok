-- Assembly MISC follows the block on that assembly, not the catalog part flag.
-- A member with no block keeps the previous share. Draft lines recompute.
-- Published, submitted, accepted, and job copies are not in the update.
-- 0156 is reserved. 0178 is unused. 0213 is the share of the line price.

create table if not exists assembly_block_types (
  id serial primary key,
  user_id text not null,
  name text not null,
  mode text not null default 'shop',
  constraint assembly_block_types_mode_chk check (mode in ('shop', 'zero'))
);

create unique index if not exists assembly_block_types_name_idx
  on assembly_block_types (user_id, lower(name));

create table if not exists assembly_blocks (
  id serial primary key,
  user_id text not null,
  assembly_id int not null references parts(id) on delete cascade,
  name text not null,
  mode text not null default 'shop',
  misc_pct double precision,
  constraint assembly_blocks_mode_chk check (mode in ('shop', 'zero', 'rate'))
);

create unique index if not exists assembly_blocks_name_idx
  on assembly_blocks (assembly_id, lower(name));

alter table assembly_members add column if not exists block_id int references assembly_blocks(id) on delete set null;

alter table line_items add column if not exists misc_resolved boolean not null default false;

create table if not exists assembly_block_audit (
  id bigserial primary key,
  shop_id text not null,
  actor_id text not null,
  assembly_id int,
  block_name text not null default '',
  old_mode text,
  new_mode text,
  old_pct double precision,
  new_pct double precision,
  created_at timestamptz not null default now()
);

create index if not exists assembly_block_audit_shop_idx
  on assembly_block_audit (shop_id, created_at, id);

create table if not exists assembly_block_uploads (
  id text not null,
  shop_id text not null,
  seq int not null,
  total int not null,
  filename text not null,
  bytes bytea not null,
  primary key (id, seq)
);

create table if not exists assembly_block_previews (
  id text primary key,
  shop_id text not null,
  actor_id text not null,
  plan jsonb not null,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);

insert into assembly_block_types (user_id, name, mode)
select u.user_id, s.name, s.mode
  from (select distinct user_id from parts) u
  cross join (values
    ('Control Panel', 'shop'),
    ('Mimic', 'shop'),
    ('PB Station', 'shop'),
    ('Modular J-Box', 'shop'),
    ('Field Material', 'zero'),
    ('Tees & Drops', 'zero'),
    ('Motor Cables', 'zero'),
    ('Trunk Cables', 'zero')
  ) as s(name, mode)
on conflict (user_id, lower(name)) do nothing;

do $blocks$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    return;
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'line_items' and column_name = 'misc_resolved'
  ) then
    return;
  end if;
  execute $refresh$
    with ranked as (
      select li.id as line_id,
             p.id as part_id,
             coalesce(p.is_assembly, false) as is_assembly,
             coalesce(p.misc_applies, true) as misc_applies,
             row_number() over (
               partition by li.id
               order by (
                 select count(*) from assembly_members m
                  where m.user_id = p.user_id and m.assembly_id = p.id
               ) desc, p.id
             ) as rn
        from line_items li
        join projects pr on pr.id = li.project_id
        join parts p
          on p.user_id = li.user_id
         and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
       where pr.status = 'estimate'
         and pr.bid_state = 'draft'
         and btrim(coalesce(li.part_number, '')) <> ''
         and (li.section = 'Material' or li.section like 'Material %')
    ),
    chosen as (
      select line_id, part_id, is_assembly, misc_applies from ranked where rn = 1
    ),
    kids as (
      select c.line_id,
             pr.misc_pct as shop_pct,
             m.qty as member_qty,
             ch.unit_cost as child_cost,
             coalesce(m.customer_supplied, false) as supplied,
             coalesce(ch.misc_applies, true) as misc_applies,
             b.id as block_id,
             b.mode as block_mode,
             b.misc_pct as block_pct
        from chosen c
        join line_items li on li.id = c.line_id
        join projects pr on pr.id = li.project_id
        join assembly_members m on m.assembly_id = c.part_id
        join parts ch on ch.id = m.component_id
        left join assembly_blocks b on b.id = m.block_id
       where c.is_assembly
    ),
    rolled as (
      select line_id,
             bool_or(block_id is not null and not supplied and member_qty > 0) as any_block,
             coalesce(bool_or(not supplied and member_qty > 0 and misc_applies and block_id is null), false) as legacy_on,
             coalesce(sum(case when not supplied and member_qty > 0 then member_qty * child_cost else 0 end), 0) as all_ext,
             coalesce(sum(case when not supplied and member_qty > 0 and misc_applies and block_id is null then member_qty * child_cost else 0 end), 0) as legacy_ext,
             coalesce(sum(
               case
                 when supplied or not (member_qty > 0) then 0
                 when block_id is null then case when misc_applies then member_qty * child_cost * shop_pct else 0 end
                 when block_mode = 'zero' then 0
                 when block_mode = 'rate' then member_qty * child_cost * coalesce(block_pct, 0)
                 else member_qty * child_cost * shop_pct
               end
             ), 0) as weighted
        from kids
       group by line_id
    )
    update line_items li
       set misc_applies = case
             when not c.is_assembly then c.misc_applies
             when coalesce(r.any_block, false) then coalesce(r.weighted, 0) > 0
             else coalesce(r.legacy_on, false)
           end,
           misc_resolved = coalesce(c.is_assembly, false) and coalesce(r.any_block, false),
           misc_base = case
             when not c.is_assembly then null
             when coalesce(r.any_block, false) and coalesce(r.all_ext, 0) > 0 and li.unit_cost > 0
               then least(li.unit_cost, (r.weighted / r.all_ext) * li.unit_cost)
             when coalesce(r.any_block, false) then 0
             when coalesce(r.legacy_on, false) and coalesce(r.all_ext, 0) > 0 and li.unit_cost > 0
               then least(li.unit_cost, li.unit_cost * least(1, r.legacy_ext / r.all_ext))
             else 0
           end
      from chosen c
      left join rolled r on r.line_id = c.line_id
     where li.id = c.line_id
  $refresh$;
end
$blocks$;
