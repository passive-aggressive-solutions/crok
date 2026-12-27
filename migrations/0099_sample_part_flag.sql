-- 0099. Flag sample parts that still match the bundled materials file.
--
-- 0095 marked a row from_sample only when source_id was set. The materials
-- file has no id column, so those parts were stored without one and Clear
-- left them behind. This flags parts on the sample and demo shops whose
-- part number, description, prices, and notes still match that file.
-- A part a person added, or whose number, description, price, or notes
-- they changed, does not match and is left alone. Real shops are not touched.
--
-- The bundled materials list that this migration used to carry (part numbers,
-- descriptions, prices, and notes) was removed from the repository. Databases
-- that already ran 0099 keep the flags it set. On a fresh database the list is
-- empty, so nothing is flagged here; no bundled catalog ships any more.
-- bundled rows: 0

create temp table _crok_0099_material (
  part_number text not null,
  description text not null,
  unit_cost numeric not null,
  list_price numeric not null,
  notes text not null
);

do $$
begin
  if to_regclass('public.parts') is null then
    return;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'parts' and column_name = 'from_sample'
  ) then
    return;
  end if;

  update parts p
     set from_sample = true
    from _crok_0099_material k
   where p.user_id in ('sample-owner', 'sample-lexington', 'demo-shop-owner')
     and coalesce(p.is_assembly, false) = false
     and p.from_sample = false
     and btrim(p.part_number) = k.part_number
     and btrim(p.description) = k.description
     and round(coalesce(p.unit_cost, 0)::numeric, 2) = k.unit_cost
     and round(coalesce(p.list_price, 0)::numeric, 2) = k.list_price
     and coalesce(p.notes, '') = k.notes;
end $$;

drop table if exists _crok_0099_material;
