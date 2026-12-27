-- Sample shops were seeded with weekend overtime on. Weekend hours are straight
-- time until 40 hours, then overtime, unless an owner or admin turns this on.
-- Only the sample shops are corrected. A real shop keeps the choice it saved.
update time_shop_settings
   set weekend_ot = false
 where shop_id in ('sample-owner', 'sample-lexington')
   and weekend_ot = true;
