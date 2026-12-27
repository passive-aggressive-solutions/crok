-- Columns and tables the device writers insert that a fresh migrate never created.
-- Same class of bug as print_logo_id: the request path papered over a missing
-- column (or swallowed the error), so a database built only from migrations
-- rejected the write.
--
-- ingest_samples.mem_used_mb: 0014 created the table without it. ensureIngest
-- listed the column only inside CREATE TABLE IF NOT EXISTS, which does nothing
-- once 0014 has run, and the insert was hidden by an empty catch. Modalix and
-- the 4090 then had no power history.
-- documents.file_data / page_text, bid upload pieces, UPS readings and the
-- change log were created only by request-time ensure* helpers.

alter table ingest_samples add column if not exists mem_used_mb double precision not null default 0;

alter table documents add column if not exists file_data bytea;
alter table documents add column if not exists page_text text not null default '';

create table if not exists bid_uploads (
  id text primary key,
  user_id text not null,
  filename text not null,
  bid_name text not null,
  client text not null default '',
  content_type text not null default 'application/pdf',
  industry_id int not null,
  score_card_id int not null,
  total_chunks int not null,
  created_at timestamptz not null default now()
);

create table if not exists bid_upload_chunks (
  upload_id text not null,
  seq int not null,
  data bytea not null,
  primary key (upload_id, seq)
);

create table if not exists ups_readings (
  id serial primary key,
  shop_id text not null default 'shop',
  payload text not null,
  recorded_at timestamptz not null default now()
);

create table if not exists shop_changes (
  id serial primary key,
  user_id text not null default '',
  kind text not null,
  sentence text not null,
  at timestamptz not null default now()
);
