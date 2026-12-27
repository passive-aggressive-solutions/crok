-- 0152. Hourly container samples for Diagnostics > Deploys > Pipeline.
--
-- One row per Proxmox CT per hour. cpu_avg and cpu_max are cores in use
-- (rrd cpu fraction times maxcpu). mem_avg, mem_max, and maxmem are bytes.
-- The in-process sweep upserts the latest hours and deletes rows older than
-- 90 days. lxc_labels is the optional display name, role, and hide flag.
-- Discovery still decides which containers exist. Additive and idempotent.
-- No request path changes the schema.

create table if not exists lxc_metric_hours (
  ts timestamptz not null,
  node text not null,
  vmid integer not null,
  cpu_avg double precision not null,
  cpu_max double precision not null,
  mem_avg double precision not null,
  mem_max double precision not null,
  maxmem bigint not null,
  primary key (ts, node, vmid)
);

create index if not exists lxc_metric_hours_node_vmid_ts_idx
  on lxc_metric_hours (node, vmid, ts desc);

create table if not exists lxc_labels (
  node text not null,
  vmid integer not null,
  display_name text not null default '',
  role text not null default '',
  hidden boolean not null default false,
  primary key (node, vmid)
);

do $$ begin
  alter table lxc_labels
    add constraint lxc_labels_role_chk
    check (role in ('', 'app', 'db', 'staging', 'ci-runner', 'egress', 'other'));
exception when duplicate_object then null;
end $$;
