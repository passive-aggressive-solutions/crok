-- Down path for 0235_estimate_builder_frame_size.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. Saved frame sizes go away.
-- Frames draw at auto-fit again. Safe to run twice.

alter table estimate_builder_areas drop constraint if exists estimate_builder_areas_size_chk;
alter table estimate_builder_systems drop constraint if exists estimate_builder_systems_size_chk;
alter table estimate_builder_zones drop constraint if exists estimate_builder_zones_size_chk;

alter table estimate_builder_areas drop column if exists width;
alter table estimate_builder_areas drop column if exists height;
alter table estimate_builder_systems drop column if exists width;
alter table estimate_builder_systems drop column if exists height;
alter table estimate_builder_zones drop column if exists width;
alter table estimate_builder_zones drop column if exists height;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0235_estimate_builder_frame_size.sql';
  end if;
end
$$;
