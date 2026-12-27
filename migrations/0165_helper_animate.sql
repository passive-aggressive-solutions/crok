-- Per-user "Animate helper" switch, beside the help level on assistant_prefs.
-- mode stays the level (off / noob / novice / expert). animate is eyes, blinks,
-- and the idle wobble. Default on. A module save copies the user's value so a
-- new row does not turn motion back on.
-- 0156 is reserved and unused. 0162 is left unused. This file is 0165.
-- Additive only. Applied once, in basename order, by scripts/migrate.mjs.

alter table assistant_prefs add column if not exists animate boolean not null default true;
