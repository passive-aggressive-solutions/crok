-- Blocks saved as shop with no percent were the sheet default, not a chosen rate.
-- A name that is a zero block type (Field Material, Tees & Drops, Motor Cables,
-- Trunk Cables), ignoring case, "&" / "and", and a trailing SECTION, becomes zero.
-- A row that already has a percent keeps that percent.
-- Draft allowances update when Apply to drafts runs again. This file does not
-- reprice estimates. 0156 is reserved. 0178 is unused. 0218 is the preview job.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $zero$
begin
  if to_regclass('public.assembly_blocks') is null then
    return;
  end if;
  if to_regclass('public.assembly_block_types') is null then
    return;
  end if;
  update assembly_blocks b
     set mode = 'zero'
   where b.mode = 'shop'
     and b.misc_pct is null
     and exists (
       select 1
         from assembly_block_types t
        where t.user_id = b.user_id
          and t.mode = 'zero'
          and regexp_replace(
                btrim(regexp_replace(regexp_replace(lower(replace(b.name, '&', ' and ')), '[^a-z0-9]+', ' ', 'g'), '[[:space:]]+', ' ', 'g')),
                ' section$', ''
              )
              = regexp_replace(
                btrim(regexp_replace(regexp_replace(lower(replace(t.name, '&', ' and ')), '[^a-z0-9]+', ' ', 'g'), '[[:space:]]+', ' ', 'g')),
                ' section$', ''
              )
     );
end
$zero$;
