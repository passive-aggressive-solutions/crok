-- Whether this person keeps the left menu open (labels showing, page shifted over).
-- Null means they have not chosen yet, so the menu stays collapsed until they hover.
alter table user_prefs add column if not exists menu_pinned boolean;
