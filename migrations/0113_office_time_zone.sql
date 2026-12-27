-- Each office keeps an IANA time zone. Clocks and time entry stay on the
-- device. This zone is for office-local times (office cards, a job's schedule,
-- reports grouped by office).
--
-- The column default is America/New_York, including rows that already exist.
-- The update below names only the sample shops (Harbor & Pine and Lexington).
-- A real company's office is not in that list. Running this file again sets
-- the same sample value and leaves every other shop's zone alone.

alter table office_locations add column if not exists time_zone text;

update office_locations
   set time_zone = 'America/New_York'
 where time_zone is null
    or btrim(time_zone) = '';

alter table office_locations alter column time_zone set default 'America/New_York';
alter table office_locations alter column time_zone set not null;

update office_locations
   set time_zone = 'America/New_York'
 where shop_id in ('sample-owner', 'sample-lexington');

alter table office_locations drop constraint if exists office_locations_time_zone_fmt;
alter table office_locations add constraint office_locations_time_zone_fmt
  check (time_zone ~ '^[A-Za-z0-9_+-]{1,32}(/[A-Za-z0-9_+-]{1,48}){0,2}$');
