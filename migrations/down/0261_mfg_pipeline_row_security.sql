-- Down path for 0261_mfg_pipeline_row_security.sql. crok migrate does not apply this file.
-- Row security goes back to how 0254, 0255, and 0257 left it. No row changes.
-- purchase_shortage_links keeps row security on without force, as 0257 created it.
-- Safe to run twice.

do $$
declare
  t text;
begin
  foreach t in array array[
    'stock_locations', 'stock_bins', 'stock_items', 'recv_pools', 'recv_receipts',
    'recv_receipt_lines', 'stock_ledger', 'stock_adjustments'
  ] loop
    if to_regclass(t) is null then
      continue;
    end if;
    execute format('drop policy if exists %I on %I', t || '_shop', t);
    execute format('alter table %I no force row level security', t);
    execute format('alter table %I disable row level security', t);
  end loop;

  if to_regclass('purchase_shortage_links') is not null then
    alter table purchase_shortage_links no force row level security;
  end if;

  if to_regclass('pipeline_live_events') is not null then
    drop policy if exists pipeline_live_events_install on pipeline_live_events;
    alter table pipeline_live_events no force row level security;
    alter table pipeline_live_events disable row level security;
  end if;

  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0261_mfg_pipeline_row_security.sql';
  end if;
end
$$;
