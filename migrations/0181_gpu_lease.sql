-- One GPU job at a time for this database.
--
-- Bid OCR, receipt OCR, app Ollama calls, and image jobs take this row.
-- A crashed holder is reclaimed when expires_at passes. 0180 is the section schedule.
-- The card itself is still /run/lock/crok-gpu.lock on the GPU host: that file
-- is shared by the image service and the Ollama gateway, including a second
-- desk's workers. This row cannot see another database's jobs.
--
-- Applied once, in basename order, by scripts/migrate.mjs.

create table if not exists gpu_lease (
  id smallint primary key default 1 check (id = 1),
  holder text not null default '',
  purpose text not null default '',
  job_ref text not null default '',
  acquired_at timestamptz,
  expires_at timestamptz
);

insert into gpu_lease (id)
values (1)
on conflict (id) do nothing;
