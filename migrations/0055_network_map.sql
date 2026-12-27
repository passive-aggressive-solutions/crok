-- Network map: one row per LAN address (or per offline VM/CT with no address).
-- Owner-only data; read and written only through
-- src/lib/network-map.ts, which checks the caller's email on the server.
-- Deliberately flat so a future installer can reorganize it.
-- Additive and idempotent. Applied once by scripts/migrate.mjs.
create table if not exists network_device (
  key text primary key,               -- ip, or e.g. 'vm:105' when there is no address
  ip text not null default '',
  mac text not null default '',
  vendor text not null default '',
  hostname text not null default '',
  device text not null default '',
  role text not null default '',
  subnet text not null default '',
  how_identified text not null default '',
  open_ports text not null default '',
  addressing text not null default '',
  confidence text not null default '',
  status text not null default '',
  flags text[] not null default '{}',
  notes text not null default '',
  scanned_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
