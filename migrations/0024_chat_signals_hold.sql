-- Keep WebRTC offers around long enough for both desks to poll.
-- First reader used to delete the row; a second tab or late /chat open missed the ring.
alter table chat_signals add column if not exists taken_at timestamptz;
create index if not exists chat_signals_taken_idx on chat_signals (taken_at);
