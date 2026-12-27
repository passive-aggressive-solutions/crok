-- Extra template hours on an estimate line, and a lock on a shop list item.
-- eng_hours and shop_hours already exist. The other six DA–DH types land here.
-- A locked list item stays readable. Chief Estimator, Admin, and Owner can change it.
-- 0156 is reserved. 0178 is unused. This is 0195.

alter table line_items add column if not exists eng_ot_hours double precision not null default 0;
alter table line_items add column if not exists su_db_hours double precision not null default 0;
alter table line_items add column if not exists su_db_ot_hours double precision not null default 0;
alter table line_items add column if not exists sb_hours double precision not null default 0;
alter table line_items add column if not exists sb_ot_hours double precision not null default 0;
alter table line_items add column if not exists shop_wire_hours double precision not null default 0;

alter table tab_items add column if not exists locked boolean not null default false;
