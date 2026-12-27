-- Industry types (lockable) and standardized bid score cards. GPU digests 200+ page packets into these.
create table if not exists industry_types (
  id serial primary key,
  user_id text not null,
  name text not null,
  locked boolean not null default false,
  sort_order int not null default 0
);
create unique index if not exists industry_types_user_name_idx on industry_types (user_id, name);

create table if not exists score_cards (
  id serial primary key,
  user_id text not null,
  industry_id int not null references industry_types(id) on delete cascade,
  name text not null,
  description text not null default '',
  locked boolean not null default false,
  sort_order int not null default 0
);
create index if not exists score_cards_industry_idx on score_cards (industry_id);

create table if not exists score_card_lines (
  id serial primary key,
  user_id text not null,
  card_id int not null references score_cards(id) on delete cascade,
  name text not null,
  weight int not null default 10,
  sort_order int not null default 0,
  notes text not null default ''
);
create index if not exists score_card_lines_card_idx on score_card_lines (card_id);

create table if not exists bid_reviews (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  card_id int not null references score_cards(id) on delete restrict,
  document_id int,
  overall double precision not null default 0,
  status text not null default 'draft',
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists bid_reviews_project_idx on bid_reviews (project_id);

create table if not exists bid_review_scores (
  id serial primary key,
  user_id text not null,
  review_id int not null references bid_reviews(id) on delete cascade,
  line_id int not null references score_card_lines(id) on delete cascade,
  score double precision not null default 0,
  notes text not null default ''
);

alter table documents add column if not exists kind text not null default 'expense';
alter table documents add column if not exists industry_id int;
alter table documents add column if not exists score_card_id int;
alter table documents add column if not exists storage_key text;
