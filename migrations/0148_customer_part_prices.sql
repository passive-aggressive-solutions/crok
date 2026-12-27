-- One customer's part prices from an estimating workbook (raw, misc, markup).
-- part_key is the normalized part number. part_id is set when the catalog has that part.

create table if not exists customer_part_prices (
  id serial primary key,
  shop_id text not null,
  customer_id uuid not null references crm_accounts (id) on delete cascade,
  part_id int references parts (id) on delete set null,
  part_key text not null check (char_length(part_key) between 1 and 120),
  raw_cost double precision not null default 0,
  misc_cost double precision not null default 0,
  markup double precision not null default 0,
  price_date date,
  batch_id bigint,
  updated_at timestamptz not null default now()
);

create unique index if not exists customer_part_prices_uq
  on customer_part_prices (shop_id, customer_id, lower(part_key));

create index if not exists customer_part_prices_shop_idx
  on customer_part_prices (shop_id, customer_id);
