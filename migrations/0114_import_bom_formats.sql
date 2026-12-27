-- Fishbowl and Katana are shared-import source formats (bills of materials).
-- The check calls crok_source_format_ok, so replacing the function is enough.

create or replace function crok_source_format_ok(fmt text) returns boolean
language sql immutable as $$
  select fmt is null or fmt in (
    'crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave', 'stack', 'planswift', 'bluebeam',
    'qbtime', 'procore', 'jobnimbus', 'fishbowl', 'katana'
  )
$$;
