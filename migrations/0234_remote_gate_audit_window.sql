-- Remote gate audit window. Repeat refusals for the same person, address,
-- ingress class, and reason share one row for 10 minutes (hit_count).
-- Email is not stored. 0156 is reserved. 0178 is unused. 0233 created the table.
--
-- Down path: migrations/down/0234_remote_gate_audit_window.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table remote_gate_audit add column if not exists hit_count integer not null default 1;
alter table remote_gate_audit add column if not exists last_at timestamptz;

update remote_gate_audit set last_at = at where last_at is null;
update remote_gate_audit set email = '' where email <> '';

alter table remote_gate_audit alter column last_at set default now();
alter table remote_gate_audit alter column last_at set not null;

create index if not exists remote_gate_audit_window_idx
  on remote_gate_audit (user_id, trusted_ip, ingress, reason, action, at desc);
