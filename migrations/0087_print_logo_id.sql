-- Letterhead chosen for an estimate. createJob writes this column.
-- ensureLogos() also adds it at runtime; a fresh database must have it first.
alter table projects add column if not exists print_logo_id int;
