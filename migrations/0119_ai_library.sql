-- Local document library for the shop assistant.
-- Chunk text is sealed in the app. This table has no prompt and no answer column.
-- Embeddings are double precision[] so retrieval works before pgvector is installed.
-- When the extension exists it is created; search still uses the array until a later step.

do $$
begin
  create extension if not exists vector;
exception
  when others then
    raise notice 'pgvector is not installed yet: %', sqlerrm;
end $$;

-- The assistant role, when present, must not bypass row security.
-- Creating the role is best-effort: a hosted database may forbid it.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'crok_ai') then
    begin
      create role crok_ai nosuperuser nobypassrls nologin;
    exception
      when others then
        raise notice 'crok_ai role was not created: %', sqlerrm;
    end;
  end if;
  if exists (
    select 1 from pg_roles
     where rolname = 'crok_ai' and (rolbypassrls or rolsuper)
  ) then
    raise exception 'crok_ai must not BYPASSRLS and must not be superuser';
  end if;
end $$;

create table if not exists ai_shop_settings (
  shop_id text primary key,
  indexing_enabled boolean not null default false,
  controlled_indexing boolean not null default false,
  embed_model text not null default 'my-embedder',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists ai_folders (
  id bigserial primary key,
  shop_id text not null,
  path text not null,
  classification text not null,
  indexed boolean not null default false,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  unique (shop_id, path),
  check (classification in ('public', 'internal', 'cui', 'cui_sp_expt', 'itar', 'ear')),
  check (path !~ '\.\.')
);

create table if not exists ai_person (
  shop_id text not null,
  user_id text not null,
  us_person boolean not null default false,
  cui_cleared boolean not null default false,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);

create table if not exists ai_ear_grants (
  shop_id text not null,
  user_id text not null,
  eccn text not null,
  primary key (shop_id, user_id, eccn),
  check (eccn ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$')
);

create table if not exists ai_documents (
  id bigserial primary key,
  shop_id text not null,
  owner_user_id text not null,
  source_kind text not null,
  source_id text not null,
  folder_path text not null default '',
  filename text not null,
  classification text not null,
  acl text not null default 'shop',
  xero_sourced boolean not null default false,
  eccn text not null default '',
  extractor text not null default '',
  status text not null,
  created_at timestamptz not null default now(),
  unique (shop_id, source_kind, source_id),
  check (classification in ('public', 'internal', 'cui', 'cui_sp_expt', 'itar', 'ear')),
  check (acl in ('shop', 'owner')),
  check (source_kind in ('my_files', 'job_file', 'shelf', 'receipt', 'bid', 'upload')),
  check (status in ('indexed', 'rejected_malware', 'refused', 'needs_ocr'))
);

create index if not exists ai_documents_shop_idx on ai_documents (shop_id, status);

create table if not exists ai_chunks (
  id bigserial primary key,
  document_id bigint not null references ai_documents(id) on delete cascade,
  shop_id text not null,
  owner_user_id text not null,
  classification text not null,
  acl text not null,
  page_no int not null default 1,
  byte_start int not null default 0,
  byte_end int not null default 0,
  ordinal int not null,
  text_sealed text not null,
  embedding double precision[] not null,
  created_at timestamptz not null default now(),
  check (classification in ('public', 'internal', 'cui', 'cui_sp_expt', 'itar', 'ear')),
  check (acl in ('shop', 'owner'))
);

create index if not exists ai_chunks_shop_idx on ai_chunks (shop_id, document_id);

-- Append-only access log. No prompt column. No answer column.
create table if not exists ai_access (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  action text not null,
  source_kind text not null default '',
  source_id text not null default '',
  document_ids bigint[] not null default '{}',
  chunk_ids bigint[] not null default '{}',
  classification text not null default '',
  model_id text not null default '',
  prev_hash text not null default '',
  row_hash text not null default '',
  created_at timestamptz not null default now(),
  check (action in (
    'ingest', 'reject_malware', 'query', 'retrieve', 'delete', 'revoke',
    'model_enable', 'model_disable', 'label_change', 'claim', 'complete',
    'mismatch', 'index_setting', 'clearance', 'refused_model'
  ))
);

create index if not exists ai_access_shop_idx on ai_access (shop_id, id);

create or replace function ai_access_chain() returns trigger
language plpgsql as $$
declare
  prev text;
begin
  new.created_at := coalesce(new.created_at, clock_timestamp());
  perform pg_advisory_xact_lock(hashtext('ai-access:' || new.shop_id));
  select a.row_hash into prev
    from ai_access a
   where a.shop_id = new.shop_id
   order by a.id desc
   limit 1;
  new.prev_hash := coalesce(prev, '');
  new.row_hash := md5(concat_ws(
    '|', new.prev_hash, new.shop_id, new.user_id, new.action,
    new.source_id, new.classification, new.model_id, new.created_at::text
  ));
  return new;
end $$;

create or replace function ai_access_freeze() returns trigger
language plpgsql as $$
begin
  raise exception 'ai_access is append-only';
end $$;

drop trigger if exists ai_access_chain on ai_access;
create trigger ai_access_chain
  before insert on ai_access
  for each row execute function ai_access_chain();

drop trigger if exists ai_access_freeze on ai_access;
create trigger ai_access_freeze
  before update or delete on ai_access
  for each row execute function ai_access_freeze();

alter table ai_documents enable row level security;
alter table ai_chunks enable row level security;
alter table ai_access enable row level security;

drop policy if exists ai_documents_shop on ai_documents;
create policy ai_documents_shop on ai_documents
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_chunks_shop on ai_chunks;
create policy ai_chunks_shop on ai_chunks
  using (
    shop_id = current_setting('crok.shop_id', true)
    and (acl = 'shop' or owner_user_id = current_setting('crok.user_id', true))
  )
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists ai_access_shop on ai_access;
create policy ai_access_shop on ai_access
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
