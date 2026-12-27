-- Phone ring for chat calls. One Web Push subscription per person per device.
-- Manufacturing notices (0253) stay on the desk. They are not Web Push.
-- 0156 is reserved. 0178 is unused. 0257 is purchasing. This file is 0258.
--
-- Down path: migrations/down/0258_call_phone_ring.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table chat_prefs add column if not exists phone_ring boolean not null default false;

create table if not exists call_push_devices (
  id bigserial primary key,
  user_id text not null,
  endpoint text not null,
  p256dh text not null,
  auth_key text not null,
  phone_ring boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint call_push_devices_user_endpoint unique (user_id, endpoint),
  constraint call_push_devices_endpoint_https check (endpoint like 'https://%')
);

create index if not exists call_push_devices_user_idx on call_push_devices (user_id);

alter table call_push_devices enable row level security;
alter table call_push_devices force row level security;
drop policy if exists call_push_devices_owner on call_push_devices;
create policy call_push_devices_owner on call_push_devices
  using (user_id = current_setting('crok.user_id', true))
  with check (user_id = current_setting('crok.user_id', true));

create table if not exists call_phone_rings (
  id bigserial primary key,
  conversation_id int not null,
  caller_id text not null,
  callee_id text not null,
  media text not null,
  state text not null default 'ringing',
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  constraint call_phone_rings_media_chk check (media in ('audio', 'video', 'group')),
  constraint call_phone_rings_state_chk check (state in ('ringing', 'answered', 'declined', 'missed', 'cancelled'))
);

create index if not exists call_phone_rings_open_idx
  on call_phone_rings (state, started_at);
create index if not exists call_phone_rings_caller_idx
  on call_phone_rings (caller_id, started_at desc);
create index if not exists call_phone_rings_callee_idx
  on call_phone_rings (callee_id, started_at desc);

alter table call_phone_rings enable row level security;
alter table call_phone_rings force row level security;
drop policy if exists call_phone_rings_parties on call_phone_rings;
create policy call_phone_rings_parties on call_phone_rings
  using (
    caller_id = current_setting('crok.user_id', true)
    or callee_id = current_setting('crok.user_id', true)
  )
  with check (
    caller_id = current_setting('crok.user_id', true)
    or callee_id = current_setting('crok.user_id', true)
  );
