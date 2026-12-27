-- Passkey-only sign-in, per company. Off until an owner turns it on after step-up.
-- When on, a person who already has a passkey signs in with it alone and the password is refused
-- for that person. A person with no passkey keeps the password, so nobody is locked out.
-- No passkey row is read, changed, or removed by this file.
-- 0279 is mail row security. 0156 is reserved. 0178 is unused. 0280 is owner gates and 0281 is system import. This file is 0282.

alter table shop_auth_policy add column if not exists passkey_only boolean not null default false;
