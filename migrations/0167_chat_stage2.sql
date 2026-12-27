-- Chat stage 2: attachments, mentions, unread, and edit/delete log.
-- Bytes live on the chat module volume. This file stores the pointer only.
-- Additive. Existing rows are not updated.
-- 0156 is reserved and unused. 0162 is unused.
-- 0165 is helper animate. 0166 is channels and topics. This file is 0167.

set local lock_timeout = '2s';

alter table chat_channel_message add column if not exists edited_at timestamptz;
alter table chat_channel_message add column if not exists deleted_at timestamptz;
alter table chat_channel_message add column if not exists deleted_by text not null default '';

do $$
begin
  if to_regclass('public.chat_messages') is not null then
    execute 'alter table chat_messages add column if not exists edited_at timestamptz';
    execute 'alter table chat_messages add column if not exists deleted_at timestamptz';
    execute 'alter table chat_messages add column if not exists deleted_by text not null default ''''';
  end if;
end $$;

create table if not exists chat_attachment (
  id serial primary key,
  company_id text not null,
  shop_id text not null,
  surface text not null,
  channel_id int,
  topic_id int,
  conversation_id int,
  message_id int not null,
  filename text not null,
  content_type text not null default 'application/octet-stream',
  size_bytes int not null,
  sha256 text not null,
  volume_id int,
  volume_key text,
  uploaded_by text not null,
  created_at timestamptz not null default now(),
  constraint chat_attachment_surface_chk check (surface in ('channel', 'thread')),
  constraint chat_attachment_name_chk check (char_length(btrim(filename)) between 1 and 180),
  constraint chat_attachment_size_chk check (size_bytes > 0 and size_bytes <= 26214400)
);

create index if not exists chat_attachment_message_idx
  on chat_attachment (surface, message_id);

create index if not exists chat_attachment_company_idx
  on chat_attachment (company_id, shop_id);

create table if not exists chat_mention (
  id serial primary key,
  company_id text not null,
  shop_id text not null default '',
  surface text not null,
  message_id int not null,
  channel_id int,
  topic_id int,
  conversation_id int,
  mentioned_user_id text not null,
  created_at timestamptz not null default now(),
  constraint chat_mention_surface_chk check (surface in ('channel', 'thread'))
);

create index if not exists chat_mention_message_idx
  on chat_mention (surface, message_id);

create index if not exists chat_mention_user_idx
  on chat_mention (mentioned_user_id, created_at desc);

create table if not exists chat_read (
  user_id text not null,
  surface text not null,
  target_id int not null,
  company_id text not null,
  shop_id text not null default '',
  last_read_message_id int not null default 0,
  read_at timestamptz not null default now(),
  primary key (user_id, surface, target_id),
  constraint chat_read_surface_chk check (surface in ('topic', 'thread'))
);

create table if not exists chat_message_event (
  id bigserial primary key,
  company_id text not null,
  shop_id text not null default '',
  surface text not null,
  message_id int not null,
  action text not null,
  actor_id text not null,
  body_before text not null default '',
  body_after text not null default '',
  created_at timestamptz not null default now(),
  constraint chat_message_event_surface_chk check (surface in ('channel', 'thread')),
  constraint chat_message_event_action_chk check (action in ('edit', 'delete'))
);

create index if not exists chat_message_event_message_idx
  on chat_message_event (surface, message_id, created_at);
