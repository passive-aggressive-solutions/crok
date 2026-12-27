-- Manufacturing notices. The outbox row is written in the same transaction as the
-- shop-floor change. A worker sweep delivers it later.
-- 0252 is the vault blocklist. This file is 0253.
-- 0246 stays unused. 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0253_mfg_notices.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table work_orders add column if not exists due_on date;

alter table work_order_handoffs add column if not exists accepted_by text not null default '';
alter table work_order_handoffs add column if not exists accepted_at timestamptz;

create table if not exists mfg_event_outbox (
  id bigserial primary key,
  shop_id text not null,
  kind text not null,
  subject_kind text not null,
  subject_id text not null,
  actor_id text not null default '',
  title text not null,
  detail text not null default '',
  href text not null default '',
  dedupe_key text not null,
  recipient_ids jsonb not null default '[]'::jsonb,
  status text not null default 'pending',
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text not null default '',
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  constraint mfg_event_outbox_kind_chk check (kind in (
    'wo_created', 'wo_released', 'wo_held', 'wo_completed', 'release_approval_needed',
    'kit_short', 'kit_picked', 'handoff_sent', 'handoff_accepted',
    'routing_step_started', 'routing_step_done', 'qc_check_failed',
    'ncr_opened', 'ncr_close_needed', 'ncr_closed',
    'ul_label_issued', 'ul_label_voided', 'item_late'
  )),
  constraint mfg_event_outbox_status_chk check (status in ('pending', 'delivered', 'dead')),
  constraint mfg_event_outbox_dedupe_uq unique (shop_id, dedupe_key)
);

create index if not exists mfg_event_outbox_pending_idx
  on mfg_event_outbox (next_attempt_at, id) where status = 'pending';
create index if not exists mfg_event_outbox_shop_idx
  on mfg_event_outbox (shop_id, id desc);

create table if not exists mfg_event_subscriptions (
  shop_id text not null,
  user_id text not null,
  kind text not null,
  email boolean not null default false,
  primary key (shop_id, user_id, kind)
);

create table if not exists mfg_notify_prefs (
  shop_id text not null,
  user_id text not null,
  browser_opt_in boolean not null default false,
  customized boolean not null default false,
  primary key (shop_id, user_id)
);

create table if not exists mfg_notifications (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  outbox_id bigint not null references mfg_event_outbox(id) on delete cascade,
  kind text not null,
  title text not null,
  detail text not null default '',
  href text not null default '',
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint mfg_notifications_once unique (outbox_id, user_id)
);

create index if not exists mfg_notifications_user_idx
  on mfg_notifications (shop_id, user_id, id desc);

create table if not exists mfg_deliveries (
  shop_id text not null,
  outbox_id bigint not null references mfg_event_outbox(id) on delete cascade,
  user_id text not null,
  channel text not null,
  status text not null default 'sent',
  sent_at timestamptz not null default now(),
  primary key (outbox_id, user_id, channel),
  constraint mfg_deliveries_channel_chk check (channel in ('bell', 'browser', 'email'))
);

create table if not exists mfg_todos (
  id bigserial primary key,
  shop_id text not null,
  user_id text not null,
  outbox_id bigint references mfg_event_outbox(id) on delete cascade,
  kind text not null,
  subject_kind text not null,
  subject_id text not null,
  title text not null,
  href text not null default '',
  done_at timestamptz,
  created_at timestamptz not null default now(),
  constraint mfg_todos_once unique (shop_id, user_id, kind, subject_kind, subject_id)
);

create index if not exists mfg_todos_open_idx
  on mfg_todos (shop_id, user_id, id) where done_at is null;
