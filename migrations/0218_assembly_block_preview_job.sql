-- Assembly block sheet sync finishes in the background.
-- The panel polls status, and a ready preview stays until it is applied,
-- discarded, or seven days old. 0156 is reserved. 0178 is unused. 0217 is the patch notice.
-- The table comes from 0214. A replay that has not created it yet does nothing.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $job$
begin
  if to_regclass('public.assembly_block_previews') is null then
    return;
  end if;
  alter table assembly_block_previews add column if not exists status text not null default 'ready';
  alter table assembly_block_previews add column if not exists error text;
  alter table assembly_block_previews add column if not exists progress jsonb;
  alter table assembly_block_previews add column if not exists expires_at timestamptz;
  update assembly_block_previews
     set expires_at = created_at + interval '7 days'
   where expires_at is null;
  update assembly_block_previews
     set progress = '{"sheetsDone":0,"sheetsTotal":0}'::jsonb
   where progress is null;
  begin
    alter table assembly_block_previews
      add constraint assembly_block_previews_status_chk
      check (status in ('running', 'ready', 'failed', 'discarded'));
  exception when duplicate_object then null;
  end;
  create index if not exists assembly_block_previews_shop_idx
    on assembly_block_previews (shop_id, created_at desc);
end
$job$;
