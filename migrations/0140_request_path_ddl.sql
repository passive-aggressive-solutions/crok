-- Tables and columns that requests used to create on first use. ALTER TABLE
-- takes an exclusive lock even when the column is already there. shopUsersFor
-- calls ensureAccess, which altered employees on a second connection while an
-- accept held locks on that table. The same class of wait is what 0129 moved
-- off the field-job path. Each statement is skipped when the object is already
-- there. Numbers already stored are not rewritten.
--
-- 0136 is already on main. A lower number sorts before a migration that may
-- already be applied, so this file is 0140. 0130, 0132, and 0135 are not used.
-- 0131 stays reserved. 0137 through 0139 are reserved. These statements do
-- not depend on 0133 or 0136.
--
-- CREATE INDEX IF NOT EXISTS still takes ShareLock when the index is already
-- there, and a request that did that waited out a 2s lock_timeout on first
-- load. This file fails in 2s instead of queueing behind a writer. The
-- setting is local to the migration transaction.

set local lock_timeout = '2s';

create table if not exists shop_roles (
  id serial primary key,
  shop_id text not null,
  slug text not null,
  label text not null,
  is_system boolean not null default false,
  defaults text not null default '{}',
  unique (shop_id, slug)
);

create table if not exists role_grants (
  shop_id text not null,
  role_slug text not null,
  screen_no int not null,
  object_id text not null,
  mode text not null default 'show',
  primary key (shop_id, role_slug, screen_no, object_id)
);

create table if not exists catalog_prefs (
  user_id text not null,
  module_id text not null,
  catalogs text not null default '[]',
  primary key (user_id, module_id)
);

create table if not exists cockpit_modules (
  slug text primary key,
  store text not null,
  status text not null,
  unit text not null,
  host text,
  created_at timestamptz not null default now()
);
alter table cockpit_modules add column if not exists host text;

create table if not exists employee_records (
  employee_id int primary key,
  employee_no text not null default '',
  preferred_name text not null default '',
  phone text not null default '',
  title text not null default '',
  department text not null default '',
  hire_date text not null default '',
  status text not null default 'active',
  exempt boolean not null default false,
  address text not null default '',
  city text not null default '',
  state text not null default '',
  postal text not null default '',
  emergency_name text not null default '',
  emergency_phone text not null default '',
  manager text not null default ''
);

create table if not exists shop_groups (
  slug text primary key,
  label text not null
);
insert into shop_groups (slug, label) values ('uploaders', 'Uploaders')
on conflict (slug) do nothing;

create table if not exists employee_groups (
  employee_id int not null,
  group_slug text not null,
  primary key (employee_id, group_slug)
);

alter table projects add column if not exists business_pct double precision not null default 0;
alter table projects add column if not exists business_tabs text not null default '[]';

create table if not exists knox_drops (
  id text primary key,
  user_id text not null,
  label text not null,
  size int not null default 0,
  days int not null default 7,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists print_logos (
  id serial primary key,
  user_id text not null,
  name text not null,
  content_type text not null default 'image/jpeg',
  public_path text,
  storage_key text,
  data bytea,
  copied_from int,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
alter table print_logos add column if not exists data bytea;
alter table print_logos add column if not exists copied_from int;
create index if not exists print_logos_user_idx on print_logos (user_id);

create table if not exists mail_settings (
  shop_id text primary key,
  mode text not null default 'off',
  config text not null default '{}',
  secrets_enc text,
  updated_by text,
  updated_at timestamptz not null default now()
);
create table if not exists mail_user_accounts (
  shop_id text not null,
  user_id text not null,
  mode text not null,
  address text not null,
  login text not null,
  secret_enc text not null,
  provisioned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);
create table if not exists mail_oauth_pending (
  nonce text primary key,
  shop_id text not null,
  user_id text not null,
  provider text not null,
  verifier text not null,
  expires_at timestamptz not null
);
create table if not exists mail_domain_claims (
  domain text primary key,
  shop_id text not null,
  verify_token text not null,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

alter table parts add column if not exists source_id int;
alter table parts add column if not exists catalogs text not null default '[]';

create table if not exists shop_drops (
  id serial primary key,
  user_id text not null,
  label text not null,
  size int not null default 0,
  days int not null default 7,
  expires_at timestamptz not null,
  cipher bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists shop_drops_exp_idx on shop_drops (expires_at);

alter table bid_reviews alter column project_id drop not null;
alter table bid_reviews add column if not exists title text not null default '';
alter table bid_reviews add column if not exists client text not null default '';

create table if not exists shop_files (
  id serial primary key,
  user_id text not null,
  filename text not null,
  content_type text not null default 'application/octet-stream',
  size int not null default 0,
  data bytea,
  doc_class text not null default 'Record',
  rev int not null default 1,
  status text not null default 'kept',
  pocket_id int,
  project_id int,
  field_job_id int,
  supersedes_id int,
  shop_id text,
  host_id text,
  sha256 text,
  moved_at timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  locked_by text,
  locked_at timestamptz,
  issued_by text,
  issued_at timestamptz
);
alter table shop_files add column if not exists shop_id text;
alter table shop_files add column if not exists host_id text;
alter table shop_files add column if not exists sha256 text;
alter table shop_files add column if not exists moved_at timestamptz;
create index if not exists shop_files_project_idx on shop_files (project_id);
create index if not exists shop_files_job_idx on shop_files (field_job_id);
create index if not exists shop_files_shop_idx on shop_files (shop_id);
create index if not exists shop_files_inline_idx on shop_files (id) where data is not null;

alter table time_segments alter column code_id drop not null;

-- Person-keyed number counters that 0128 kept. 0128 removes a format only when
-- next_seq is still 1 and nothing was numbered under that id. A counter that
-- already moved, or a person who still owns an estimate or a job, stayed.
-- Allocation uses the shop. When that person sits in exactly one shop, the
-- further-ahead next_seq is copied onto the shop and the person row is
-- removed. An existing shop format keeps its prefix. A person in no shop, or
-- in more than one, is listed and left. Project numbers and job numbers are
-- not rewritten. Running this again changes nothing further.

do $$
declare
  r record;
  removed int := 0;
begin
  if to_regclass('public.estimate_number_formats') is null then
    return;
  end if;

  execute 'alter table estimate_number_formats no force row level security';

  create temp table if not exists _crok_0140_shops (shop_id text primary key);
  truncate _crok_0140_shops;

  if to_regclass('public.employees') is not null then
    insert into _crok_0140_shops (shop_id)
    select distinct btrim(shop_id)
      from employees
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;
  if to_regclass('public.company') is not null then
    insert into _crok_0140_shops (shop_id)
    select distinct btrim(shop_id)
      from company
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;
  if to_regclass('public.shop_roles') is not null then
    insert into _crok_0140_shops (shop_id)
    select distinct btrim(shop_id)
      from shop_roles
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;

  if not exists (select 1 from _crok_0140_shops) then
    raise notice 'no shop list, so per-user number counters were left in place';
    execute 'alter table estimate_number_formats force row level security';
    return;
  end if;

  if to_regclass('public.employees') is null then
    execute 'alter table estimate_number_formats force row level security';
    return;
  end if;

  create temp table if not exists _crok_0140_map (
    old_shop text not null,
    kind text not null,
    new_shop text not null,
    primary key (old_shop, kind)
  );
  truncate _crok_0140_map;

  insert into _crok_0140_map (old_shop, kind, new_shop)
  select f.shop_id, f.kind, min(btrim(e.shop_id))
    from estimate_number_formats f
    join employees e
      on btrim(coalesce(e.user_id, '')) = f.shop_id
     and e.shop_id is not null
     and btrim(e.shop_id) <> ''
   where not exists (select 1 from _crok_0140_shops s where s.shop_id = f.shop_id)
   group by f.shop_id, f.kind
  having count(distinct btrim(e.shop_id)) = 1
     and min(btrim(e.shop_id)) <> f.shop_id;

  update estimate_number_formats shop
     set next_seq = greatest(shop.next_seq, person.next_seq)
    from _crok_0140_map m
    join estimate_number_formats person
      on person.shop_id = m.old_shop
     and person.kind = m.kind
   where shop.shop_id = m.new_shop
     and shop.kind = m.kind;

  insert into estimate_number_formats (
    shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq
  )
  select distinct on (m.new_shop, f.kind)
         m.new_shop, f.kind, f.prefix, f.pad_width, f.year_suffix, f.year_sep, f.year_first, f.next_seq
    from _crok_0140_map m
    join estimate_number_formats f
      on f.shop_id = m.old_shop
     and f.kind = m.kind
   where not exists (
     select 1 from estimate_number_formats s
      where s.shop_id = m.new_shop and s.kind = m.kind
   )
   order by m.new_shop, f.kind, f.next_seq desc, f.shop_id
  on conflict (shop_id, kind) do update
    set next_seq = greatest(estimate_number_formats.next_seq, excluded.next_seq);

  delete from estimate_number_formats f
   using _crok_0140_map m
   where f.shop_id = m.old_shop
     and f.kind = m.kind;
  get diagnostics removed = row_count;
  raise notice 'per-user number counters folded onto a shop: %', removed;

  for r in
    select f.shop_id, f.kind, f.next_seq
      from estimate_number_formats f
     where not exists (select 1 from _crok_0140_shops s where s.shop_id = f.shop_id)
     order by f.shop_id, f.kind
  loop
    raise notice 'per-user number counter % kind % next % was left in place',
      r.shop_id, r.kind, r.next_seq;
  end loop;

  execute 'alter table estimate_number_formats force row level security';
end $$;

-- Indexes requests used to create on first load. Older migrations already
-- create most of these; repeating them here is what retires the request
-- path. Each one is IF NOT EXISTS. The expense delete runs first and is
-- safe to run again: it removes an older row that shares a document, and
-- once the unique index exists a second pass deletes nothing.

delete from expense_items a
using expense_items b
where a.document_id is not null
  and a.document_id = b.document_id
  and a.user_id = b.user_id
  and a.id < b.id;

create unique index if not exists expense_items_one_per_document
  on expense_items (user_id, document_id)
  where document_id is not null;

create unique index if not exists estimate_revisions_project_rev_idx
  on estimate_revisions (project_id, rev);

create index if not exists attachments_project_idx on attachments (project_id);
create index if not exists attachments_user_idx on attachments (user_id);

create index if not exists accreditation_logos_shop_idx
  on accreditation_logos (shop_id, sort_order);

create index if not exists storage_volume_job_node_status
  on storage_volume_job (node, status);
create unique index if not exists storage_volume_job_one_open
  on storage_volume_job (volume_id)
  where status in ('requested', 'approved', 'running');
