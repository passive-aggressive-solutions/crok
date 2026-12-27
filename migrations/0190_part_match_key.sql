-- Normalized part-number lookup. 1756-EN2T and 1756EN2T share one key.
-- This file does not update or rewrite parts. It only adds an expression index.
-- customer_supplied already exists (0146) and stays the supplied flag.
-- 0156 is reserved. 0178 is unused. The next file after 0189 is this one.
--
-- 0191 replaces this expression. Dots and slashes were stripped here, which
-- collapsed 1/2 with 12 and 1.5 with 15. Leave this file as it was applied.
-- lock_timeout is 5 seconds. A lock wait rolls this file back.

set local lock_timeout = '5s';
set local statement_timeout = '10min';

create index if not exists parts_user_part_match_idx
  on parts (user_id, upper(regexp_replace(part_number, '[[:space:]./\\-]', '', 'g')))
  where coalesce(is_assembly, false) = false and part_number <> '';
