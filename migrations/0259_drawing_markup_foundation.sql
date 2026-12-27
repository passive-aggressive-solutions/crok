-- Drawing markup foundation. Change requests, their marks, and comments, plus a per-shop switch.
-- The switch is off. Nothing reads or writes these tables until a later change adds the screen.
-- Marks live in CROK as data over a drawing revision. The drawing file is never changed here.
-- 0258 is the phone-ring change. 0156 is reserved. 0178 is unused. This file is 0259.
--
-- Down path: migrations/down/0259_drawing_markup_foundation.sql. crok migrate does not run it.
-- Low risk: three new tables and one defaulted column. No existing row is rewritten.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table drawing_vault_settings add column if not exists markup_enabled boolean not null default false;

create table if not exists drawing_markup_requests (
  id bigserial primary key,
  shop_id text not null,
  drawing_id bigint not null references drawings (id) on delete cascade,
  base_revision_id bigint not null references drawing_revisions (id) on delete cascade,
  base_sha256 text,
  title text not null default '',
  status text not null default 'draft',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  decided_by text,
  decided_at timestamptz,
  decision_note text not null default '',
  applied_revision_id bigint references drawing_revisions (id) on delete set null,
  applied_by text,
  applied_at timestamptz,
  constraint drawing_markup_requests_status_chk check (
    status in ('draft', 'submitted', 'in_review', 'changes_requested', 'approved', 'rejected', 'applied', 'withdrawn', 'conflict')
  ),
  constraint drawing_markup_requests_sha_chk check (base_sha256 is null or base_sha256 ~ '^[0-9a-f]{64}$'),
  constraint drawing_markup_requests_title_chk check (char_length(title) <= 200),
  constraint drawing_markup_requests_note_chk check (char_length(decision_note) <= 2000)
);

create index if not exists drawing_markup_requests_drawing_idx on drawing_markup_requests (shop_id, drawing_id, created_at desc);
create index if not exists drawing_markup_requests_status_idx on drawing_markup_requests (shop_id, status, updated_at desc);

create table if not exists drawing_markup_marks (
  id bigserial primary key,
  shop_id text not null,
  request_id bigint not null references drawing_markup_requests (id) on delete cascade,
  seq integer not null,
  kind text not null,
  layout text not null default 'Model',
  handle text,
  entity_type text,
  entity_layer text,
  fingerprint text,
  geometry jsonb not null default '{}'::jsonb,
  payload jsonb not null default '{}'::jsonb,
  apply_class text not null default 'manual',
  state text not null default 'open',
  review_note text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint drawing_markup_marks_seq_chk check (seq between 1 and 500),
  constraint drawing_markup_marks_kind_chk check (kind in ('change_text', 'delete', 'move', 'note', 'cloud', 'freehand')),
  constraint drawing_markup_marks_class_chk check (apply_class in ('auto', 'assisted', 'manual')),
  constraint drawing_markup_marks_state_chk check (
    state in ('open', 'accepted', 'rejected', 'conflict', 'orphaned', 'applied', 'skipped')
  ),
  constraint drawing_markup_marks_freehand_chk check (kind <> 'freehand' or apply_class = 'manual'),
  constraint drawing_markup_marks_handle_chk check (handle is null or handle ~ '^[0-9A-Fa-f]{1,16}$'),
  constraint drawing_markup_marks_geometry_chk check (octet_length(geometry::text) <= 65536),
  constraint drawing_markup_marks_payload_chk check (octet_length(payload::text) <= 4096),
  constraint drawing_markup_marks_note_chk check (char_length(review_note) <= 2000),
  constraint drawing_markup_marks_seq_uniq unique (request_id, seq)
);

create index if not exists drawing_markup_marks_request_idx on drawing_markup_marks (shop_id, request_id, seq);

create table if not exists drawing_markup_comments (
  id bigserial primary key,
  shop_id text not null,
  request_id bigint not null references drawing_markup_requests (id) on delete cascade,
  mark_id bigint references drawing_markup_marks (id) on delete cascade,
  author text not null default '',
  body text not null,
  created_at timestamptz not null default now(),
  constraint drawing_markup_comments_body_chk check (char_length(body) between 1 and 2000)
);

create index if not exists drawing_markup_comments_request_idx on drawing_markup_comments (shop_id, request_id, created_at);

alter table drawing_markup_requests enable row level security;
alter table drawing_markup_requests force row level security;
drop policy if exists drawing_markup_requests_shop on drawing_markup_requests;
create policy drawing_markup_requests_shop on drawing_markup_requests
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_markup_marks enable row level security;
alter table drawing_markup_marks force row level security;
drop policy if exists drawing_markup_marks_shop on drawing_markup_marks;
create policy drawing_markup_marks_shop on drawing_markup_marks
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_markup_comments enable row level security;
alter table drawing_markup_comments force row level security;
drop policy if exists drawing_markup_comments_shop on drawing_markup_comments;
create policy drawing_markup_comments_shop on drawing_markup_comments
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
