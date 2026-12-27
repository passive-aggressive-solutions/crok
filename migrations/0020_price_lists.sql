-- Staged catalog price lists. Approved lists cut over at next Eastern midnight.
create table if not exists price_lists (
  id serial primary key,
  shop_id text not null,
  owner_user_id text not null,
  catalog text not null,
  filename text not null default '',
  status text not null default 'pending',
  created_by text not null,
  created_at timestamptz not null default now(),
  approved_by text,
  approved_at timestamptz,
  apply_after timestamptz,
  applied_at timestamptz,
  rejected_by text,
  note text not null default ''
);
create index if not exists price_lists_shop_idx on price_lists (shop_id, status, created_at desc);

create table if not exists price_list_rows (
  id serial primary key,
  list_id int not null references price_lists(id) on delete cascade,
  part_number text not null,
  description text not null default '',
  uom text not null default 'ea',
  unit_cost double precision not null default 0,
  list_price double precision not null default 0,
  manufacturer text not null default '',
  mfg_part text not null default '',
  vendor text not null default '',
  notes text not null default '',
  action text not null default 'update',
  issue text not null default ''
);
create index if not exists price_list_rows_list_idx on price_list_rows (list_id);
