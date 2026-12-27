-- Shop time rules. Week start, day length, hours before overtime, and the
-- clock (AM/PM or military) move off each person's time_prefs onto the shop.
-- Weekend OT is already a shop switch (0082) and is not copied: the old
-- per-person column defaulted to true, so it cannot tell a choice from that
-- default. A shop with no owner prefs keeps Monday, 8, 40, and AM/PM.
-- Weekend hours stay straight time until the weekly cap unless Weekend OT is on.

alter table time_shop_settings add column if not exists week_start text not null default 'Monday';
alter table time_shop_settings add column if not exists day_hours text not null default '8';
alter table time_shop_settings add column if not exists week_hours text not null default '40';
alter table time_shop_settings add column if not exists clock_style text not null default 'ampm';

insert into time_shop_settings (shop_id, week_start, day_hours, week_hours, clock_style)
select o.shop_id,
       case when p.week_start = 'Sunday' then 'Sunday' else 'Monday' end,
       case
         when p.day_hours ~ '^[0-9]+(\.[0-9]+)?$'
          and p.day_hours::numeric >= 0.25
          and p.day_hours::numeric <= 24
         then p.day_hours
         else '8'
       end,
       case
         when p.week_hours ~ '^[0-9]+(\.[0-9]+)?$'
          and p.week_hours::numeric >= 0.25
          and p.week_hours::numeric <= 168
         then p.week_hours
         else '40'
       end,
       case when p.clock_style = 'military' then 'military' else 'ampm' end
from (
  select distinct on (e.shop_id) e.shop_id, e.user_id
  from employees e
  where coalesce(e.user_id, '') <> ''
    and (
      lower(trim(e.role)) = 'owner'
      or exists (
        select 1 from shop_owner so
        where so.email = lower(trim(e.email))
      )
    )
  order by e.shop_id,
           case when lower(trim(e.role)) = 'owner' then 0 else 1 end,
           e.id
) o
left join time_prefs p on p.user_id = o.user_id
on conflict (shop_id) do update set
  week_start = excluded.week_start,
  day_hours = excluded.day_hours,
  week_hours = excluded.week_hours,
  clock_style = excluded.clock_style;

alter table time_shop_settings drop constraint if exists time_shop_week_start_chk;
alter table time_shop_settings
  add constraint time_shop_week_start_chk check (week_start in ('Monday', 'Sunday'));

alter table time_shop_settings drop constraint if exists time_shop_clock_style_chk;
alter table time_shop_settings
  add constraint time_shop_clock_style_chk check (clock_style in ('ampm', 'military'));
