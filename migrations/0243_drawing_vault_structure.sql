-- Vault folder tree, number scheme, properties, lifecycle, and drawing import batches.
-- A drawing does not need a job. field_job_id may be null. The folder tree is the place.
-- Imported bytes stay on the engineering-files volume. This file stores no file bytes.
-- 0156 is reserved. 0178 is unused. 0242 is the drawing preview cache.
-- This is 0243.
--
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists drawing_folder_templates (
  id bigserial primary key,
  shop_id text not null,
  name text not null,
  tree text not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint drawing_folder_templates_name_check check (char_length(btrim(name)) between 1 and 80),
  constraint drawing_folder_templates_tree_check check (char_length(tree) between 2 and 8000)
);

create unique index if not exists drawing_folder_templates_name_idx
  on drawing_folder_templates (shop_id, lower(name))
  where deleted_at is null;

create table if not exists drawing_folders (
  id bigserial primary key,
  shop_id text not null,
  parent_id bigint references drawing_folders (id) on delete restrict,
  name text not null,
  sort_order integer not null default 0,
  template_id bigint references drawing_folder_templates (id) on delete set null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint drawing_folders_name_check check (char_length(btrim(name)) between 1 and 80),
  constraint drawing_folders_no_self check (parent_id is null or parent_id <> id)
);

create unique index if not exists drawing_folders_root_idx
  on drawing_folders (shop_id, lower(name))
  where deleted_at is null and parent_id is null;

create unique index if not exists drawing_folders_child_idx
  on drawing_folders (shop_id, parent_id, lower(name))
  where deleted_at is null and parent_id is not null;

create index if not exists drawing_folders_parent_idx on drawing_folders (shop_id, parent_id);

create table if not exists drawing_number_schemes (
  shop_id text primary key,
  prefix text not null default '',
  separator text not null default '-',
  sequence_width integer not null default 4,
  next_seq bigint not null default 1,
  updated_at timestamptz not null default now(),
  constraint drawing_number_schemes_width_check check (sequence_width between 1 and 10),
  constraint drawing_number_schemes_sep_check check (char_length(separator) <= 3),
  constraint drawing_number_schemes_prefix_check check (char_length(prefix) <= 20),
  constraint drawing_number_schemes_seq_check check (next_seq >= 1)
);

create table if not exists drawing_property_defs (
  id bigserial primary key,
  shop_id text not null,
  name text not null,
  value_type text not null,
  required boolean not null default false,
  pick_list text not null default '',
  sort_order integer not null default 0,
  deleted_at timestamptz,
  constraint drawing_property_defs_name_check check (char_length(btrim(name)) between 1 and 60),
  constraint drawing_property_defs_type_check check (value_type in ('text', 'number', 'date', 'pick'))
);

create unique index if not exists drawing_property_defs_name_idx
  on drawing_property_defs (shop_id, lower(name))
  where deleted_at is null;

create table if not exists drawing_states (
  id bigserial primary key,
  shop_id text not null,
  name text not null,
  sort_order integer not null default 0,
  deleted_at timestamptz,
  constraint drawing_states_name_check check (char_length(btrim(name)) between 1 and 40)
);

create unique index if not exists drawing_states_name_idx
  on drawing_states (shop_id, lower(name))
  where deleted_at is null;

create table if not exists drawing_state_moves (
  id bigserial primary key,
  shop_id text not null,
  from_state_id bigint not null references drawing_states (id) on delete cascade,
  to_state_id bigint not null references drawing_states (id) on delete cascade,
  role_key text not null,
  constraint drawing_state_moves_role_check check (role_key in ('edit', 'admin')),
  constraint drawing_state_moves_distinct_check check (from_state_id <> to_state_id)
);

create unique index if not exists drawing_state_moves_edge_idx
  on drawing_state_moves (shop_id, from_state_id, to_state_id, role_key);

create table if not exists drawing_import_batches (
  id bigserial primary key,
  shop_id text not null,
  created_by text not null default '',
  source text not null,
  status text not null default 'staged',
  conflict text not null default 'skip',
  target_folder_id bigint references drawing_folders (id) on delete set null,
  source_path text not null default '',
  csv_text text not null default '',
  mapping text not null default '',
  summary text not null default '',
  volume_id int,
  volume_key text,
  total_bytes bigint not null default 0,
  next_offset bigint not null default 0,
  bytes_written bigint not null default 0,
  error text not null default '',
  step_up_at timestamptz,
  lock_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by text,
  constraint drawing_import_batches_source_check check (source in ('vault', 'pdm', 'folder', 'zip')),
  constraint drawing_import_batches_status_check check (
    status in ('staged', 'preview', 'running', 'paused', 'done', 'canceled', 'undone', 'failed')
  ),
  constraint drawing_import_batches_conflict_check check (conflict in ('skip', 'revision', 'rename')),
  constraint drawing_import_batches_sizes_check check (total_bytes >= 0 and next_offset >= 0 and bytes_written >= 0)
);

create index if not exists drawing_import_batches_shop_idx
  on drawing_import_batches (shop_id, created_at desc);

create table if not exists drawing_import_maps (
  shop_id text not null,
  source text not null,
  mapping text not null,
  updated_at timestamptz not null default now(),
  primary key (shop_id, source),
  constraint drawing_import_maps_source_check check (source in ('vault', 'pdm', 'folder', 'zip'))
);

alter table drawings alter column field_job_id drop not null;

alter table drawings add column if not exists folder_id bigint references drawing_folders (id) on delete restrict;
alter table drawings add column if not exists state_id bigint references drawing_states (id) on delete restrict;
alter table drawings add column if not exists import_batch_id bigint references drawing_import_batches (id) on delete restrict;

create index if not exists drawings_folder_idx on drawings (shop_id, folder_id);
create index if not exists drawings_import_batch_idx on drawings (shop_id, import_batch_id);

create unique index if not exists drawings_number_uidx
  on drawings (shop_id, lower(drawing_number))
  where deleted_at is null and drawing_number is not null and btrim(drawing_number) <> '';

alter table drawing_revisions add column if not exists import_batch_id bigint references drawing_import_batches (id) on delete restrict;
alter table drawing_revisions add column if not exists source_revision text;
alter table drawing_revisions add column if not exists source_state text;
alter table drawing_revisions add column if not exists properties text not null default '';

create index if not exists drawing_revisions_import_idx on drawing_revisions (shop_id, import_batch_id);

create table if not exists drawing_import_files (
  id bigserial primary key,
  shop_id text not null,
  batch_id bigint not null references drawing_import_batches (id) on delete cascade,
  ordinal integer not null,
  relative_path text not null default '',
  filename text not null default '',
  folder_path text not null default '',
  size_bytes bigint not null default 0,
  sha256 text,
  revision_label text not null default '',
  version_label text not null default '',
  state_name text not null default '',
  drawing_number text not null default '',
  title text not null default '',
  category text not null default '',
  description text not null default '',
  job_number text not null default '',
  properties text not null default '',
  plan text not null default '',
  result text not null default '',
  message text not null default '',
  drawing_id bigint references drawings (id) on delete set null,
  revision_id bigint references drawing_revisions (id) on delete set null,
  constraint drawing_import_files_ordinal_check check (ordinal >= 0),
  constraint drawing_import_files_size_check check (size_bytes >= 0)
);

create unique index if not exists drawing_import_files_ordinal_idx
  on drawing_import_files (batch_id, ordinal);

create index if not exists drawing_import_files_batch_idx on drawing_import_files (shop_id, batch_id, ordinal);

alter table drawing_folder_templates enable row level security;
alter table drawing_folder_templates force row level security;
drop policy if exists drawing_folder_templates_shop on drawing_folder_templates;
create policy drawing_folder_templates_shop on drawing_folder_templates
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_folders enable row level security;
alter table drawing_folders force row level security;
drop policy if exists drawing_folders_shop on drawing_folders;
create policy drawing_folders_shop on drawing_folders
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_number_schemes enable row level security;
alter table drawing_number_schemes force row level security;
drop policy if exists drawing_number_schemes_shop on drawing_number_schemes;
create policy drawing_number_schemes_shop on drawing_number_schemes
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_property_defs enable row level security;
alter table drawing_property_defs force row level security;
drop policy if exists drawing_property_defs_shop on drawing_property_defs;
create policy drawing_property_defs_shop on drawing_property_defs
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_states enable row level security;
alter table drawing_states force row level security;
drop policy if exists drawing_states_shop on drawing_states;
create policy drawing_states_shop on drawing_states
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_state_moves enable row level security;
alter table drawing_state_moves force row level security;
drop policy if exists drawing_state_moves_shop on drawing_state_moves;
create policy drawing_state_moves_shop on drawing_state_moves
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_import_batches enable row level security;
alter table drawing_import_batches force row level security;
drop policy if exists drawing_import_batches_shop on drawing_import_batches;
create policy drawing_import_batches_shop on drawing_import_batches
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_import_maps enable row level security;
alter table drawing_import_maps force row level security;
drop policy if exists drawing_import_maps_shop on drawing_import_maps;
create policy drawing_import_maps_shop on drawing_import_maps
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_import_files enable row level security;
alter table drawing_import_files force row level security;
drop policy if exists drawing_import_files_shop on drawing_import_files;
create policy drawing_import_files_shop on drawing_import_files
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
