-- 0096. 0095 is already on main. Another open change may take 0097.
--
-- An authenticator pass used to be one row per person. Signing in on a phone
-- deleted the computer's pass, so the computer was sent back to the code.
-- A pass now belongs to one sign-in session. Several devices can stay verified.
-- A pass ends when that session ends, or after 12 hours, whichever is first.
-- Passes from before this change are not tied to a session, so they are cleared.
-- The authenticator enrollment itself (shop_mfa) stays. Each device enters the
-- code once more.

alter table shop_mfa_ok add column if not exists session_id text;

delete from shop_mfa_ok where session_id is null;

alter table shop_mfa_ok alter column session_id set not null;

alter table shop_mfa_ok drop constraint if exists shop_mfa_ok_session_fk;
alter table shop_mfa_ok
  add constraint shop_mfa_ok_session_fk
  foreign key (session_id) references "session" (id) on delete cascade;

create unique index if not exists shop_mfa_ok_session_uidx on shop_mfa_ok (session_id);
