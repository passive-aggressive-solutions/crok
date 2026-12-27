# CROK volume agent, phase 7: hosted mode

Phase 7 is the last module-volumes phase. It only matters for a CROK deployment that **we host
for a company**. On-prem (example-cluster / the owner's own CROK) nothing changes: no env var is set, the
new table stays empty, and volumes stay under `<pool>/crok`.

## What it does
- One CROK deployment (one database) = one company. A hosted deployment sets
  `CROK_HOSTED_TENANT=<slug>` (3–32 lowercase letters, numbers, dashes) in its site env.
- That company gets one **parent dataset per pool**: `knox/tenants/<slug>` and `tank/tenants/<slug>`
  on node2, `tank/tenants/<slug>` on node1. Its ZFS quota **is the company quota**.
- Every volume of that company is a child of it (`knox/tenants/<slug>/<volume>`). The on-prem
  `<pool>/crok` parents are off limits to a hosted deployment, and vice versa.
- CROKPIT > Company Modules > Module volumes shows a **Company storage** card (hosted only):
  a storage admin or the owner asks to set up or change the quota per pool, and only the owner approves.
- Creating, resizing or moving a volume is refused when it would not fit in the company quota
  (sum of the company's ready/adopted/provisioning volume quotas on that pool). A company quota
  can't drop below what its volumes reserve, or below used + 10%.
- The UI hides node, pool and dataset paths in hosted mode; people pick a purpose and a size.
  "Adopt existing" is hidden in hosted mode.
- Off-site copies of hosted volumes go to `tank/tenant-replicas/<slug>/<volume>` on node1.
- Every request, approval and agent result goes to the CROKPIT change log.
- Migration: `migrations/0061_storage_tenant_parent.sql` (table `storage_tenant_parent`).

## What the agent may do in hosted mode
With `CROK_TENANT=<slug>` in its env file the agent:
- treats `<root>/<slug>` as its only parents (everything from phases 3–5 then works inside them);
- may also run, for **its own slug only**:
  `zfs create -o quota=<bytes> -o compression=lz4 <root>/<slug>` and `zfs set quota=<bytes> <root>/<slug>`;
- refuses a company quota above `CROK_TENANT_QUOTA_MAX` (bytes) when that is set;
- never creates or changes the roots (`knox/tenants`, `tank/tenants`, `tank/tenant-replicas`),
  another company's parent, or any `<pool>/crok` dataset; never destroys a dataset.
  The only deletes are still old `crok-auto-*` snapshots beyond the keep counts and its own
  stale `crok-repl-*` snapshots.

## Host steps (Admin), per hosted company
Nothing to do for the owner's on-prem CROK. For each hosted company:

1. **Roots, once per host** (the agent won't create them):
   ```sh
   # node2
   zfs list knox/tenants >/dev/null 2>&1 || zfs create knox/tenants
   zfs list tank/tenants >/dev/null 2>&1 || zfs create tank/tenants
   # node1
   zfs list tank/tenants >/dev/null 2>&1 || zfs create tank/tenants
   zfs list tank/tenant-replicas >/dev/null 2>&1 || zfs create tank/tenant-replicas
   ```
2. **Replica parent, per company, on node1**: `zfs create tank/tenant-replicas/<slug>`.
3. **A separate agent instance per company** (its own token and site URL), e.g.
   `/etc/crok-volume-agent-<slug>.env`, root-only (`chmod 600`):
   ```
   CROK_NODE=node2
   CROK_TENANT=<slug>
   VOLUME_AGENT_TOKEN=<that site's VOLUME_AGENT_TOKEN>
   CROK_DESK_URL=https://<that company's CROK URL>
   CROK_REPLICA_SSH=root@node1
   CROK_TENANT_QUOTA_MAX=<bytes, the plan limit>
   ```
   The script reads `/etc/crok-volume-agent.env` by default; for a second instance copy
   `crok-volume-agent.service`/`.timer` to `crok-volume-agent-<slug>.service`/`.timer` and add
   `EnvironmentFile=/etc/crok-volume-agent-<slug>.env` to the service (variables already in the
   environment win over the default file). Keep the same sandboxing and `/etc/ssh` replication config as phase 5.
4. **Site env** for that company's deployment: `CROK_HOSTED_TENANT=<slug>` and its own
   `VOLUME_AGENT_TOKEN`. Run migration 0061 on that company's database.
5. **First test**: in that company's CROKPIT, Company storage > Knox > 10 GB > Ask to set up;
   the owner approves; within a minute `zfs get quota knox/tenants/<slug>` shows 10G.
