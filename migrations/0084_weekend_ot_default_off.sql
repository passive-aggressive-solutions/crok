-- Weekend OT defaults off. A shop with no row is off: Saturday and Sunday
-- count as straight time until the week passes 40, then as overtime.
--
-- Existing time_shop_settings rows are left as stored. A true there is an
-- explicit save. The older time_prefs.weekend_ot column defaulted to true for
-- every person, so a true there is not an explicit shop choice and is not copied.
alter table time_shop_settings alter column weekend_ot set default false;
