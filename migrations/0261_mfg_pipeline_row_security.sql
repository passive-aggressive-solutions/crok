-- Row security for the Receiving and stock tables (0254), the shortage link (0257),
-- and the live pipeline log (0255). Policy only. No row is rewritten.
-- 0260 is the cubby shortcuts change. 0156 is reserved. 0178 is unused. This file is 0261.
--
-- Shop tables: the same shop policy as the vault, forced so the owner obeys it too.
-- The app sets crok.shop_id for each shop transaction. A read without it returns no rows.
--
-- pipeline_live_events is install-wide. It has no shop_id. It is forced with an
-- install policy: only a transaction that sets crok.install_scope = 'on' sees it.
-- The Forgejo webhook and the developer Live board set that. A shop transaction does not.
--
-- Down path: migrations/down/0261_mfg_pipeline_row_security.sql. crok migrate does not run it.
-- Medium risk: a path that forgets the shop setting reads nothing and its write is refused.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $$
declare
  t text;
begin
  foreach t in array array[
    'stock_locations', 'stock_bins', 'stock_items', 'recv_pools', 'recv_receipts',
    'recv_receipt_lines', 'stock_ledger', 'stock_adjustments', 'purchase_shortage_links'
  ] loop
    if to_regclass(t) is null then
      continue;
    end if;
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %I on %I', t || '_shop', t);
    execute format(
      'create policy %I on %I using (shop_id = current_setting(''crok.shop_id'', true)) '
      'with check (shop_id = current_setting(''crok.shop_id'', true))',
      t || '_shop', t);
  end loop;

  if to_regclass('pipeline_live_events') is not null then
    alter table pipeline_live_events enable row level security;
    alter table pipeline_live_events force row level security;
    drop policy if exists pipeline_live_events_install on pipeline_live_events;
    create policy pipeline_live_events_install on pipeline_live_events
      using (current_setting('crok.install_scope', true) = 'on')
      with check (current_setting('crok.install_scope', true) = 'on');
  end if;
end
$$;
