-- Work orders. Number pools, UL or General locked at release, a discipline,
-- many orders per shell, stock orders with no job, and planning orders from
-- a published contract review.
-- 0246 is the unmerged module API (pull request 430). This file is 0247.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0247_work_orders.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists work_order_settings (
  shop_id text primary key,
  release_approval boolean not null default false,
  release_threshold numeric(14,2),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists work_order_disciplines (
  id bigserial primary key,
  shop_id text not null,
  code text not null,
  label text not null,
  sort_order int not null default 0,
  active boolean not null default true,
  unique (shop_id, code)
);

create table if not exists work_order_pools (
  shop_id text not null,
  pool text not null,
  prefix text not null,
  next_no int not null default 1,
  primary key (shop_id, pool),
  constraint work_order_pools_pool_chk check (pool in ('ul', 'general'))
);

create table if not exists work_orders (
  id bigserial primary key,
  shop_id text not null,
  wo_type text not null,
  kind text not null,
  status text not null,
  hold_status text,
  discipline text not null,
  title text not null,
  number text,
  type_locked boolean not null default false,
  field_job_id int,
  project_id int,
  shell_id int,
  shell_name text not null default '',
  parent_wo_id bigint,
  review_id int,
  amount numeric(14,2),
  approval_status text not null default 'none',
  created_by text not null default '',
  released_by text,
  released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint work_orders_type_chk check (wo_type in ('ul', 'general')),
  constraint work_orders_kind_chk check (kind in ('job', 'stock', 'planning')),
  constraint work_orders_status_chk check (status in ('draft', 'planning', 'released', 'in_progress', 'qc', 'complete', 'closed', 'hold')),
  constraint work_orders_approval_chk check (approval_status in ('none', 'pending', 'approved', 'rejected'))
);

create unique index if not exists work_orders_number_idx
  on work_orders (shop_id, number) where number is not null;
drop index if exists work_orders_review_idx;
create unique index if not exists work_orders_review_discipline_idx
  on work_orders (shop_id, review_id, discipline) where review_id is not null and kind = 'planning';
create index if not exists work_orders_shop_idx on work_orders (shop_id, status, id);
create index if not exists work_orders_job_idx on work_orders (field_job_id, shell_id);
create index if not exists work_orders_parent_idx on work_orders (parent_wo_id);

create table if not exists work_order_events (
  id bigserial primary key,
  shop_id text not null,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  action text not null,
  from_status text,
  to_status text,
  actor text not null default '',
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists work_order_events_order_idx on work_order_events (work_order_id, id);

do $$
begin
  if to_regclass('public.field_jobs') is not null then
    alter table work_orders drop constraint if exists work_orders_job_fk;
    alter table work_orders
      add constraint work_orders_job_fk foreign key (field_job_id) references field_jobs(id) on delete set null;
  end if;
  if to_regclass('public.projects') is not null then
    alter table work_orders drop constraint if exists work_orders_project_fk;
    alter table work_orders
      add constraint work_orders_project_fk foreign key (project_id) references projects(id) on delete set null;
  end if;
  if to_regclass('public.estimate_builder_shells') is not null then
    alter table work_orders drop constraint if exists work_orders_shell_fk;
    alter table work_orders
      add constraint work_orders_shell_fk foreign key (shell_id) references estimate_builder_shells(id) on delete set null;
  end if;
  if to_regclass('public.contract_reviews') is not null then
    alter table work_orders drop constraint if exists work_orders_review_fk;
    alter table work_orders
      add constraint work_orders_review_fk foreign key (review_id) references contract_reviews(id) on delete set null;
  end if;
  alter table work_orders drop constraint if exists work_orders_parent_fk;
  alter table work_orders
    add constraint work_orders_parent_fk foreign key (parent_wo_id) references work_orders(id) on delete set null;
end $$;
