-- Remote gate audit. One row when a desk or sign-in request would be refused
-- (report) or is refused (enforce). Office requests are not recorded.
-- 0156 is reserved. 0178 is unused. 0232 is job trash retention. This is 0233.
--
-- Down path: migrations/down/0233_remote_gate_audit.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists remote_gate_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id text not null default '',
  email text not null default '',
  ingress text not null,
  reason text not null,
  trusted_ip text not null default '',
  path text not null default '',
  action text not null,
  constraint remote_gate_audit_ingress_check check (ingress in ('lan', 'tunnel', 'unknown')),
  constraint remote_gate_audit_action_check check (action in ('would_refuse', 'refuse'))
);

create index if not exists remote_gate_audit_at_idx
  on remote_gate_audit (at desc);

create index if not exists remote_gate_audit_action_at_idx
  on remote_gate_audit (action, at desc);
