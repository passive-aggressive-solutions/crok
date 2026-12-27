-- Shop chat: private threads + signaling for 1:1 audio/video. Not a company OS.
create table if not exists chat_conversations (
  id serial primary key,
  shop_id text not null,
  kind text not null default 'direct',
  title text not null default '',
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chat_conversations_shop_idx on chat_conversations (shop_id, updated_at desc);

create table if not exists chat_members (
  conversation_id int not null references chat_conversations(id) on delete cascade,
  user_id text not null,
  primary key (conversation_id, user_id)
);
create index if not exists chat_members_user_idx on chat_members (user_id);

create table if not exists chat_messages (
  id serial primary key,
  conversation_id int not null references chat_conversations(id) on delete cascade,
  user_id text not null,
  kind text not null default 'text',
  body text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_convo_idx on chat_messages (conversation_id, id);

create table if not exists chat_signals (
  id serial primary key,
  conversation_id int not null references chat_conversations(id) on delete cascade,
  from_user text not null,
  to_user text not null,
  payload text not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_signals_to_idx on chat_signals (to_user, id);

create table if not exists chat_presence (
  user_id text primary key,
  shop_id text not null,
  last_seen timestamptz not null default now(),
  in_call boolean not null default false
);
create index if not exists chat_presence_shop_idx on chat_presence (shop_id, last_seen desc);
