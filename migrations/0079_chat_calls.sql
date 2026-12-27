-- Group meetings on the shop video server (LiveKit, the media container crok-media).
-- One-to-one voice and video stay peer-to-peer and do not use these tables.
-- Rows are shop-scoped: every read and write filters on shop_id.

create table if not exists chat_calls (
  id serial primary key,
  shop_id text not null,
  thread_id int not null references chat_conversations(id) on delete cascade,
  room text not null,
  kind text not null default 'group',
  started_by text not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists chat_calls_shop_thread_idx on chat_calls (shop_id, thread_id, started_at desc);
create unique index if not exists chat_calls_one_open_idx
  on chat_calls (shop_id, thread_id) where ended_at is null;

create table if not exists chat_call_participants (
  id serial primary key,
  call_id int not null references chat_calls(id) on delete cascade,
  shop_id text not null,
  user_id text not null,
  role text not null default 'participant',
  joined_at timestamptz not null default now(),
  left_at timestamptz
);
create index if not exists chat_call_participants_call_idx on chat_call_participants (call_id, joined_at);
create unique index if not exists chat_call_participants_open_uidx
  on chat_call_participants (call_id, user_id) where left_at is null;
