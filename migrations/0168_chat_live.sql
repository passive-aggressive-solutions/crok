-- Chat stage 3: notification opt-in and per-channel mute.
-- The live stream itself keeps no rows. Additive. Existing rows are not updated.
-- 0156 is reserved and unused. 0162 is unused.
-- 0165 is helper animate. 0166 is channels. 0167 is files and search. This file is 0168.

set local lock_timeout = '2s';

alter table chat_prefs add column if not exists notify_messages boolean not null default false;
alter table chat_prefs add column if not exists notify_mentions boolean not null default false;
alter table chat_prefs add column if not exists notify_calls boolean not null default false;
alter table chat_prefs add column if not exists notify_private_body boolean not null default false;

create table if not exists chat_mute (
  user_id text not null,
  surface text not null,
  target_id int not null,
  muted boolean not null default true,
  primary key (user_id, surface, target_id),
  constraint chat_mute_surface_chk check (surface in ('channel', 'thread'))
);
