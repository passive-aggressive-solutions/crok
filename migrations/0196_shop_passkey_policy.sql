-- Shop switch for everyday passkeys. Off until an owner or admin turns it on.
-- A person who already has a passkey is handled in the app, not by this default.
-- 0156 is reserved. 0178 is unused. 0195 is the list lock. This is 0196.

create table if not exists shop_auth_policy (
  shop_id text primary key,
  require_passkeys boolean not null default false
);
