-- Local AI: "Let chat make images and video (experimental)".
-- One per-company switch on ai_caps. Off by default. Additive only.
-- The app lets the business owner or the software owner change it and reads it on every chat turn.
--
-- Down path: migrations/down/0276_ai_chat_studio.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table ai_caps add column if not exists chat_studio boolean not null default false;
