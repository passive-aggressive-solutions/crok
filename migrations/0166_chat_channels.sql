-- Company chat channels and topics, beside the existing shop threads.
-- Direct and group conversations, calls, and presence stay as they are.
-- Additive only. This file does not update or delete existing rows.
-- 0156 is reserved and unused. 0162 is unused. 0165 is the helper animate column.
-- This file is 0166.
-- Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '2s';

create table if not exists chat_channel (
  id serial primary key,
  company_id text not null,
  shop_id text not null default '',
  name text not null,
  description text not null default '',
  visibility text not null default 'public',
  archived boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chat_channel_visibility_chk check (visibility in ('public', 'private')),
  constraint chat_channel_name_chk check (char_length(btrim(name)) between 1 and 80),
  constraint chat_channel_description_chk check (char_length(description) <= 500)
);

create unique index if not exists chat_channel_company_name_uq
  on chat_channel (company_id, lower(btrim(name)));

create index if not exists chat_channel_company_idx
  on chat_channel (company_id, archived, updated_at desc);

create table if not exists chat_channel_member (
  channel_id int not null references chat_channel (id) on delete cascade,
  user_id text not null,
  shop_id text not null default '',
  joined_at timestamptz not null default now(),
  primary key (channel_id, user_id)
);

create index if not exists chat_channel_member_user_idx
  on chat_channel_member (user_id);

create table if not exists chat_topic (
  id serial primary key,
  channel_id int not null references chat_channel (id) on delete cascade,
  company_id text not null,
  shop_id text not null default '',
  title text not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  constraint chat_topic_title_chk check (char_length(btrim(title)) between 1 and 120)
);

create index if not exists chat_topic_channel_activity_idx
  on chat_topic (channel_id, last_activity_at desc, id desc);

create table if not exists chat_channel_message (
  id serial primary key,
  channel_id int not null references chat_channel (id) on delete cascade,
  topic_id int not null references chat_topic (id) on delete cascade,
  company_id text not null,
  shop_id text not null default '',
  user_id text not null,
  body text not null,
  created_at timestamptz not null default now(),
  constraint chat_channel_message_body_chk check (char_length(btrim(body)) between 1 and 4000)
);

create index if not exists chat_channel_message_topic_idx
  on chat_channel_message (topic_id, id);

create index if not exists chat_channel_message_channel_idx
  on chat_channel_message (channel_id, id);

create index if not exists chat_channel_message_company_idx
  on chat_channel_message (company_id, created_at desc);

-- One public #general per company that already has a company row.
-- No topics and no messages. A company created later gets #general on first use.
insert into chat_channel (company_id, shop_id, name, description, visibility, archived, created_by)
select c.id::text, '', 'general', 'Company-wide board.', 'public', false, ''
from company c
where not exists (
  select 1 from chat_channel ch
  where ch.company_id = c.id::text
    and lower(btrim(ch.name)) = 'general'
);
