-- Which price list an estimate material line was taken from.
-- Null means the line was saved before the picker recorded a source.
-- 0156 is reserved. 0178 is unused. 0196 is the passkey switch. This is 0197.

alter table line_items add column if not exists price_list text;
