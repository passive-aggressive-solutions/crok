-- Down path for 0259_drawing_markup_foundation.sql. crok migrate does not apply this file.
-- Markup requests, marks, and comments go away. Drawings and revisions stay.
-- drawing_events rows whose action starts with markup. stay as audit history.
-- Safe to run twice.

drop table if exists drawing_markup_comments;
drop table if exists drawing_markup_marks;
drop table if exists drawing_markup_requests;

alter table drawing_vault_settings drop column if exists markup_enabled;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0259_drawing_markup_foundation.sql';
  end if;
end
$$;
