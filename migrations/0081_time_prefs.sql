-- Time settings (clock, weekend overtime). src/lib/time.ts also creates this on demand.
-- The hours report joins it so payroll overtime matches the week the phone submits.
create table if not exists time_prefs (
  user_id text primary key,
  week_start text not null default 'Monday',
  day_hours text not null default '8',
  week_hours text not null default '40',
  weekend_ot boolean not null default true,
  clock_style text not null default 'ampm',
  drop_hours text not null default '[6,7,8,9,10,11,12,13,14,15,16,17]'
);
