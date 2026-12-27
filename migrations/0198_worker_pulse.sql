-- Heartbeat for the workbook worker.
-- The web reads this row. A quiet worker means the import stays in the web process.
-- pg-boss keeps its own tables. This file does not create those.
-- 0156 is reserved. 0178 is unused. 0197 is the line price list. This is 0198.

create table if not exists crok_worker_pulse (
  name text primary key,
  seen_at timestamptz not null default now()
);
