-- Cached DXF for a drawing revision. The bytes stay on the engineering volume.
-- preview_volume_key is null until a preview has been stored.
-- 0156 is reserved. 0178 is unused. 0241 is the vault workflow. This is 0242.
--
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table drawing_revisions add column if not exists preview_volume_id int;
alter table drawing_revisions add column if not exists preview_volume_key text;
alter table drawing_revisions add column if not exists preview_sha256 text;

alter table drawing_revisions drop constraint if exists drawing_revisions_preview_sha_check;
alter table drawing_revisions add constraint drawing_revisions_preview_sha_check
  check (preview_sha256 is null or preview_sha256 ~ '^[0-9a-f]{64}$');
