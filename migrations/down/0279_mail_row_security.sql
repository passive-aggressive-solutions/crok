-- Down path for 0279_mail_row_security.sql. crok migrate does not apply this file.
-- Row security on the four mail tables goes back to how 0140 left them (off). No row changes.
-- The app code from the same change still sets crok.shop_id and crok.user_id; that is harmless without policies.
-- Safe to run twice.

do $$
declare
  t text;
begin
  foreach t in array array['mail_settings', 'mail_domain_claims'] loop
    if to_regclass(t) is null then
      continue;
    end if;
    execute format('drop policy if exists %I on %I', t || '_shop', t);
    execute format('alter table %I no force row level security', t);
    execute format('alter table %I disable row level security', t);
  end loop;

  foreach t in array array['mail_user_accounts', 'mail_oauth_pending'] loop
    if to_regclass(t) is null then
      continue;
    end if;
    execute format('drop policy if exists %I on %I', t || '_own', t);
    execute format('alter table %I no force row level security', t);
    execute format('alter table %I disable row level security', t);
  end loop;

  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0279_mail_row_security.sql';
  end if;
end
$$;
