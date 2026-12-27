-- An office can be listed on the printed proposal. Off until an owner or
-- admin turns it on. 0156 stays unused.

alter table office_locations
  add column if not exists show_on_estimate boolean not null default false;
