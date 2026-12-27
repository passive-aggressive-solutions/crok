-- Work-order kit lines. A send from the job, the estimate, or a builder
-- shell copies lines onto work orders. Won or accepted estimates open real
-- work orders. A draft estimate opens planning work orders.
-- material_id is the purchasing line (job_materials). That chain is unchanged.
-- stock_item_id and bin_id are reserved for the later inventory ledger.
-- They have no foreign key until bins exist.
-- 0246 stays with the unmerged module API. 0247 is work orders. This is 0248.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0248_work_order_bom.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table work_orders add column if not exists handoff_key text;

create unique index if not exists work_orders_handoff_key_idx
  on work_orders (shop_id, handoff_key) where handoff_key is not null;

create table if not exists work_order_bom_lines (
  id bigserial primary key,
  shop_id text not null,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  source text not null,
  source_key text not null,
  material_id int,
  part_id int,
  part_number text not null default '',
  description text not null,
  qty numeric(14,3) not null,
  unit text not null default 'ea',
  picked_qty numeric(14,3) not null default 0,
  stock_item_id bigint,
  bin_id bigint,
  sort_order int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint work_order_bom_lines_source_chk check (source in ('job', 'estimate', 'shell', 'manual')),
  constraint work_order_bom_lines_key_chk check (char_length(btrim(source_key)) between 1 and 80),
  constraint work_order_bom_lines_desc_chk check (char_length(btrim(description)) between 1 and 300),
  constraint work_order_bom_lines_qty_chk check (qty > 0),
  constraint work_order_bom_lines_picked_chk check (picked_qty >= 0 and picked_qty <= qty),
  constraint work_order_bom_lines_source_uq unique (work_order_id, source, source_key)
);

create index if not exists work_order_bom_lines_order_idx
  on work_order_bom_lines (shop_id, work_order_id, sort_order, id);
create index if not exists work_order_bom_lines_material_idx
  on work_order_bom_lines (material_id) where material_id is not null;

create table if not exists work_order_bom_picks (
  id bigserial primary key,
  shop_id text not null,
  line_id bigint not null references work_order_bom_lines(id) on delete cascade,
  qty numeric(14,3) not null,
  actor text not null default '',
  created_at timestamptz not null default now(),
  constraint work_order_bom_picks_qty_chk check (qty > 0)
);

create index if not exists work_order_bom_picks_line_idx
  on work_order_bom_picks (line_id, id);

create table if not exists work_order_handoffs (
  id bigserial primary key,
  shop_id text not null,
  source text not null,
  project_id int,
  field_job_id int,
  shell_id int,
  outcome text not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  constraint work_order_handoffs_source_chk check (source in ('job', 'estimate', 'shell')),
  constraint work_order_handoffs_outcome_chk check (outcome in ('work_order', 'planning'))
);

create index if not exists work_order_handoffs_shop_idx
  on work_order_handoffs (shop_id, id);

create table if not exists work_order_handoff_orders (
  handoff_id bigint not null references work_order_handoffs(id) on delete cascade,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  shop_id text not null,
  primary key (handoff_id, work_order_id)
);

create index if not exists work_order_handoff_orders_wo_idx
  on work_order_handoff_orders (work_order_id);

do $$
begin
  if to_regclass('public.job_materials') is not null then
    alter table work_order_bom_lines drop constraint if exists work_order_bom_lines_material_fk;
    alter table work_order_bom_lines
      add constraint work_order_bom_lines_material_fk
      foreign key (material_id) references job_materials(id) on delete set null;
  end if;
  if to_regclass('public.parts') is not null then
    alter table work_order_bom_lines drop constraint if exists work_order_bom_lines_part_fk;
    alter table work_order_bom_lines
      add constraint work_order_bom_lines_part_fk
      foreign key (part_id) references parts(id) on delete set null;
  end if;
  if to_regclass('public.projects') is not null then
    alter table work_order_handoffs drop constraint if exists work_order_handoffs_project_fk;
    alter table work_order_handoffs
      add constraint work_order_handoffs_project_fk
      foreign key (project_id) references projects(id) on delete set null;
  end if;
  if to_regclass('public.field_jobs') is not null then
    alter table work_order_handoffs drop constraint if exists work_order_handoffs_job_fk;
    alter table work_order_handoffs
      add constraint work_order_handoffs_job_fk
      foreign key (field_job_id) references field_jobs(id) on delete set null;
  end if;
  if to_regclass('public.estimate_builder_shells') is not null then
    alter table work_order_handoffs drop constraint if exists work_order_handoffs_shell_fk;
    alter table work_order_handoffs
      add constraint work_order_handoffs_shell_fk
      foreign key (shell_id) references estimate_builder_shells(id) on delete set null;
  end if;
end $$;
