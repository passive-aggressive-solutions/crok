-- New job by industry: per-shop standard cost codes and seed documents for each industry, and a
-- record of what each new job was seeded with (which also locks its industry). Additive, idempotent.
-- field_jobs is created on demand by the Job screen, so there is no FK to it here.

create table if not exists industry_cost_codes (
  id serial primary key,
  shop_id text not null,
  industry text not null check (char_length(industry) between 1 and 200),
  code text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,9}$'),
  description text not null default '' check (char_length(description) <= 200),
  sort_order int not null default 0
);
create unique index if not exists industry_cost_codes_uq on industry_cost_codes (shop_id, lower(industry), lower(code));

create table if not exists industry_seed_docs (
  id serial primary key,
  shop_id text not null,
  industry text not null check (char_length(industry) between 1 and 200),
  folder text not null check (char_length(folder) between 1 and 200),
  filename text not null check (char_length(filename) between 1 and 200),
  body text not null default '' check (char_length(body) <= 20000),
  sort_order int not null default 0
);
create unique index if not exists industry_seed_docs_uq on industry_seed_docs (shop_id, lower(industry), lower(folder), lower(filename));

-- Which industries a shop has customized (so an emptied list stays empty instead of falling back to the defaults).
create table if not exists industry_seed_custom (
  shop_id text not null,
  industry text not null,
  kind text not null check (kind in ('codes', 'docs')),
  primary key (shop_id, industry, kind)
);

create table if not exists industry_job_seeds (
  field_job_id int primary key,
  shop_id text not null,
  industry text not null,
  cost_codes int not null default 0,
  documents int not null default 0,
  locked boolean not null default true,
  seeded_at timestamptz not null default now()
);
