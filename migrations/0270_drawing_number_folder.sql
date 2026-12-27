-- A drawing number is unique in one folder, not across the whole library.
-- The same number in another folder is a different drawing.
-- This replaces the shop-wide unique index. It does not delete a drawing.
-- 0156 is reserved. 0178 is unused. 0267 is the shop wipe. 0268 is module scope. 0269 is file keep. This is 0270.
--
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

drop index if exists drawings_number_uidx;

create unique index if not exists drawings_number_folder_uidx
  on drawings (shop_id, coalesce(folder_id, 0), lower(drawing_number))
  where deleted_at is null and drawing_number is not null and btrim(drawing_number) <> '';
