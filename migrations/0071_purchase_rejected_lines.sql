-- Rejected purchase requests keep a copy of their lines for the history (the lines themselves go
-- back to draft and lose their request link). Additive only.
alter table if exists purchase_requests add column if not exists rejected_lines jsonb not null default '[]'::jsonb;
