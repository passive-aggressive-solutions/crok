-- Shop wiki for the crok helper's answers, and contribution events.
-- A revision names the person and the time. Point rows store ids and counts.
-- They do not store a question or an answer. The AI access log is not changed here.
-- 0156 is reserved and unused. This file is 0171.
-- Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '2s';

create table if not exists assistant_wiki (
  id bigserial primary key,
  shop_id text not null,
  answer_key text not null,
  screen_id text not null default '',
  module_id text not null default '',
  title text not null default '',
  body text not null,
  updated_at timestamptz not null default now(),
  constraint assistant_wiki_shop_key unique (shop_id, answer_key),
  constraint assistant_wiki_key_chk check (char_length(answer_key) <= 40),
  constraint assistant_wiki_screen_chk check (char_length(screen_id) <= 40),
  constraint assistant_wiki_module_chk check (char_length(module_id) <= 40),
  constraint assistant_wiki_title_chk check (char_length(title) <= 200),
  constraint assistant_wiki_body_chk check (char_length(body) <= 4000)
);

create table if not exists assistant_wiki_revision (
  id bigserial primary key,
  shop_id text not null,
  wiki_id bigint not null references assistant_wiki (id),
  body text not null,
  editor_user_id text not null,
  editor_name text not null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  constraint assistant_wiki_revision_body_chk check (char_length(body) <= 4000),
  constraint assistant_wiki_revision_name_chk check (char_length(editor_name) <= 80)
);

create index if not exists assistant_wiki_revision_wiki_idx
  on assistant_wiki_revision (shop_id, wiki_id, id);

create table if not exists crok_point_event (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  module_id text not null,
  kind text not null,
  subject_key text not null,
  points int not null default 0,
  undone_at timestamptz,
  created_at timestamptz not null default now(),
  constraint crok_point_event_once unique (shop_id, user_id, kind, subject_key),
  constraint crok_point_event_kind_chk check (kind in ('estimate_printed', 'estimate_accepted', 'wiki_edit')),
  constraint crok_point_event_points_chk check (points >= 0 and points <= 100),
  constraint crok_point_event_subject_chk check (char_length(subject_key) <= 80),
  constraint crok_point_event_module_chk check (char_length(module_id) <= 40)
);

create index if not exists crok_point_event_user_idx
  on crok_point_event (shop_id, user_id)
  where undone_at is null;

alter table assistant_wiki enable row level security;
alter table assistant_wiki force row level security;
alter table assistant_wiki_revision enable row level security;
alter table assistant_wiki_revision force row level security;
alter table crok_point_event enable row level security;
alter table crok_point_event force row level security;

drop policy if exists assistant_wiki_shop on assistant_wiki;
create policy assistant_wiki_shop on assistant_wiki
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists assistant_wiki_revision_shop on assistant_wiki_revision;
create policy assistant_wiki_revision_shop on assistant_wiki_revision
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists crok_point_event_shop on crok_point_event;
create policy crok_point_event_shop on crok_point_event
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
