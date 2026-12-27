-- Estimate builder frame size. Area, system, and zone frames can keep a
-- width and a height. Null means the frame fits its contents. This file
-- only adds columns and checks. It does not rewrite rows.
-- 0156 is reserved. 0178 is unused. 0234 is the remote gate window. This is 0235.
--
-- Down path: migrations/down/0235_estimate_builder_frame_size.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table estimate_builder_areas add column if not exists width double precision;
alter table estimate_builder_areas add column if not exists height double precision;
alter table estimate_builder_systems add column if not exists width double precision;
alter table estimate_builder_systems add column if not exists height double precision;
alter table estimate_builder_zones add column if not exists width double precision;
alter table estimate_builder_zones add column if not exists height double precision;

alter table estimate_builder_areas drop constraint if exists estimate_builder_areas_size_chk;
alter table estimate_builder_areas add constraint estimate_builder_areas_size_chk
  check (
    (width is null and height is null)
    or (width > 0 and height > 0 and width <= 20000 and height <= 20000)
  );

alter table estimate_builder_systems drop constraint if exists estimate_builder_systems_size_chk;
alter table estimate_builder_systems add constraint estimate_builder_systems_size_chk
  check (
    (width is null and height is null)
    or (width > 0 and height > 0 and width <= 20000 and height <= 20000)
  );

alter table estimate_builder_zones drop constraint if exists estimate_builder_zones_size_chk;
alter table estimate_builder_zones add constraint estimate_builder_zones_size_chk
  check (
    (width is null and height is null)
    or (width > 0 and height > 0 and width <= 20000 and height <= 20000)
  );
