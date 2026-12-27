-- Row security for CROK Mail (0140): mail_settings, mail_domain_claims,
-- mail_user_accounts, and mail_oauth_pending. Policy only. No row is rewritten.
-- 0278 is the pipeline stage events change. 0156 is reserved. 0178 is unused. This file is 0279.
--
-- Company tables (one row per company): the shop policy, forced so the owner obeys it too.
--   mail_settings       company mail mode and server settings (no message content)
--   mail_domain_claims  which company claimed which mail domain
-- A claim another company already holds stays unique: the insert fails on the key
-- and the app answers "That mail domain belongs to another company on CROK."
--
-- Personal tables: a person's own row only. The company owner, admins, and the
-- software owner see their own mailbox link and nobody else's.
--   mail_user_accounts  the sealed mailbox password or tokens for one person
--   mail_oauth_pending  one person's sign-in-in-progress (sealed PKCE verifier)
-- The app sets crok.shop_id and crok.user_id on every mail statement. A read
-- without them returns no rows, and a write is refused.
--
-- crok.mail_scope = 'shop' lets one statement see the whole company's links. The
-- app sets it only for: the hosted mailbox seat count, forgetting every link when
-- an admin changes the company's mail mode, and the step-up company export,
-- reset, and restore. The links stay sealed with MAIL_CREDENTIAL_KEY, which is
-- not in the database.
--
-- Down path: migrations/down/0279_mail_row_security.sql. crok migrate does not run it.
-- Medium risk: a mail path that forgets the settings reads nothing and its write is refused.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $$
declare
  t text;
begin
  foreach t in array array['mail_settings', 'mail_domain_claims'] loop
    if to_regclass(t) is null then
      continue;
    end if;
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %I on %I', t || '_shop', t);
    execute format(
      'create policy %I on %I using (shop_id = current_setting(''crok.shop_id'', true)) '
      'with check (shop_id = current_setting(''crok.shop_id'', true))',
      t || '_shop', t);
  end loop;

  foreach t in array array['mail_user_accounts', 'mail_oauth_pending'] loop
    if to_regclass(t) is null then
      continue;
    end if;
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %I on %I', t || '_own', t);
    execute format(
      'create policy %I on %I using ('
      'shop_id = current_setting(''crok.shop_id'', true) and ('
      'user_id = current_setting(''crok.user_id'', true) or current_setting(''crok.mail_scope'', true) = ''shop'')) '
      'with check ('
      'shop_id = current_setting(''crok.shop_id'', true) and ('
      'user_id = current_setting(''crok.user_id'', true) or current_setting(''crok.mail_scope'', true) = ''shop''))',
      t || '_own', t);
  end loop;
end
$$;
