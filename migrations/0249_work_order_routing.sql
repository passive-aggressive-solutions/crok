-- Routing templates and the steps copied onto a work order.
-- Time can point at a work order and a step. Both columns are nullable.
-- Existing time rows stay null. Hours, pay, and the weekend rule are unchanged.
-- 0246 stays with the unmerged module API. 0247 is work orders. 0248 is the kit.
-- This file is 0249.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0249_work_order_routing.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists routing_templates (
  id bigserial primary key,
  shop_id text not null,
  discipline text not null,
  name text not null,
  active boolean not null default true,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint routing_templates_discipline_chk check (discipline in ('mechanical', 'electrical', 'environmental', 'controls')),
  constraint routing_templates_name_chk check (char_length(btrim(name)) between 1 and 80),
  constraint routing_templates_name_uq unique (shop_id, discipline, name)
);

create index if not exists routing_templates_shop_idx
  on routing_templates (shop_id, discipline, name);

create table if not exists routing_template_steps (
  id bigserial primary key,
  shop_id text not null,
  template_id bigint not null references routing_templates(id) on delete cascade,
  step_no int not null,
  title text not null,
  detail text not null default '',
  sort_order int not null default 0,
  constraint routing_template_steps_no_chk check (step_no between 1 and 40),
  constraint routing_template_steps_title_chk check (char_length(btrim(title)) between 1 and 120),
  constraint routing_template_steps_no_uq unique (template_id, step_no)
);

create index if not exists routing_template_steps_template_idx
  on routing_template_steps (template_id, step_no);

create table if not exists work_order_routing_steps (
  id bigserial primary key,
  shop_id text not null,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  template_id bigint references routing_templates(id) on delete set null,
  step_no int not null,
  title text not null,
  detail text not null default '',
  status text not null default 'open',
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint work_order_routing_steps_status_chk check (status in ('open', 'in_progress', 'done', 'hold')),
  constraint work_order_routing_steps_no_chk check (step_no between 1 and 40),
  constraint work_order_routing_steps_title_chk check (char_length(btrim(title)) between 1 and 120),
  constraint work_order_routing_steps_no_uq unique (work_order_id, step_no)
);

create index if not exists work_order_routing_steps_order_idx
  on work_order_routing_steps (shop_id, work_order_id, step_no);

alter table time_segments add column if not exists work_order_id bigint;
alter table time_segments add column if not exists routing_step_id bigint;

do $$
begin
  if to_regclass('public.work_orders') is not null then
    alter table time_segments drop constraint if exists time_segments_work_order_fk;
    alter table time_segments
      add constraint time_segments_work_order_fk
      foreign key (work_order_id) references work_orders(id) on delete set null;
  end if;
  if to_regclass('public.work_order_routing_steps') is not null then
    alter table time_segments drop constraint if exists time_segments_routing_step_fk;
    alter table time_segments
      add constraint time_segments_routing_step_fk
      foreign key (routing_step_id) references work_order_routing_steps(id) on delete set null;
  end if;
end $$;

create index if not exists time_segments_work_order_idx
  on time_segments (work_order_id) where work_order_id is not null;
create index if not exists time_segments_routing_step_idx
  on time_segments (routing_step_id) where routing_step_id is not null;
