-- Module volumes, phase 1: named disk space records and the module -> volume mapping.
-- Records only. Nothing here touches a Proxmox host; status is 'planned' or 'adopted'.
-- Additive and idempotent. Applied once by scripts/migrate.mjs.

create table if not exists storage_volume (
  id serial primary key,
  name text not null unique,
  node text not null,
  pool text not null,
  dataset text not null default '',
  quota_bytes bigint not null default 0,
  mount_path text not null default '',
  purpose text not null default '',
  status text not null default 'planned',
  used_bytes bigint,
  avail_bytes bigint,
  measured_at timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

-- One module can have many volumes; a volume belongs to exactly one module (unique volume_id).
create table if not exists company_module_volume (
  module_id text not null,
  volume_id int not null unique references storage_volume(id) on delete cascade,
  role text not null default 'data',
  primary key (module_id, volume_id)
);

-- company_module.volume held a Sandbox pocket slug, not disk space. Pockets stay as folders.
-- Keep the old value in legacy_pocket for reference, then clear it. The column is kept
-- (unused) so an older deployment still reading it does not break; drop it in a later phase.
do $$
begin
  if to_regclass('company_module') is not null then
    alter table company_module add column if not exists legacy_pocket text not null default '';
    update company_module set legacy_pocket = volume where volume <> '' and legacy_pocket = '';
    update company_module set volume = '' where volume <> '';
  end if;
end $$;
