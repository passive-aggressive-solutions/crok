-- Weekend OT is a shop setting, off unless an owner or admin turns it on.
-- Saturday and Sunday are straight time until the week passes 40.
-- The old per-person time_prefs.weekend_ot column defaulted to true for
-- everyone, so it cannot tell an explicit choice from that default. It is
-- not copied. A shop with no row here is off.
create table if not exists time_shop_settings (
  shop_id text primary key,
  weekend_ot boolean not null default false
);
