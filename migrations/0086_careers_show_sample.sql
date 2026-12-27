-- Sample companies stay off the public careers board unless a Recruit Admin opts in.
-- Existing rows, including Harbor & Pine on a live install, default to off.
alter table recruit_careers_site
  add column if not exists show_sample boolean not null default false;
