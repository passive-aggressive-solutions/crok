-- Part match key, second cut. Strip whitespace and dashes only.
-- Slashes and dots stay, so a 1/2 A fuse is not a 12 A fuse and a 1.5 m
-- cord is not a 15 m cord. 1756-EN2T and 1756EN2T still share one key.
-- This file does not update or rewrite parts. It replaces the expression
-- index from 0190. 0156 is reserved. 0178 is unused.
--
-- The expression matches partMatchExpr in src/lib/part-match.ts.
-- lock_timeout is 5 seconds. A lock wait rolls this file back.

set local lock_timeout = '5s';
set local statement_timeout = '10min';

drop index if exists parts_user_part_match_idx;

create index if not exists parts_user_part_match_idx
  on parts (user_id, upper(regexp_replace(part_number, '[[:space:] ‐‑‒–—―−-]', '', 'g')))
  where coalesce(is_assembly, false) = false and part_number <> '';
