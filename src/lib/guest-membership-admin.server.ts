/**
 * Owner action behind Diagnostics > Cluster > CROK membership. Caller has already passed
 * the software-owner gate. Nothing is backfilled automatically: the owner picks guests.
 */
import { commitMajorStep } from "./auth/mfa-methods-core.ts";
import { readPveCluster } from "./diag-pve.server.ts";
import { inShopTransaction } from "./shop-tx.ts";
import {
  MEMBER_REASON_TEXT,
  cleanCluster,
  membershipScope,
  signMemberLine,
  stripMemberLines,
  validModuleName,
  validVersion,
  withMemberLine,
  type GuestKind,
} from "./guest-membership-core.ts";
import {
  checkGuests,
  forgetMembership,
  guestKey,
  loadSigningKey,
  metricsReader,
  readGuestConfig,
  readMemberEnv,
  writeGuestNotes,
} from "./guest-membership.server.ts";
import type { MembershipAdmin, MembershipGuestRow, MembershipResult } from "./guest-membership.ts";

/** Default module name from the guest's Proxmox name: "crok-db" -> "db". */
export function defaultModuleName(name: string): string {
  const t = name.toLowerCase().replace(/^crok[-_.]?/, "").replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "");
  const cut = t.slice(0, 48);
  return validModuleName(cut) ? cut : "module";
}

export async function loadMembershipAdmin(): Promise<MembershipAdmin> {
  const m = readMemberEnv();
  const pve = await readPveCluster();
  const base = {
    publicKeySet: m.publicKeySet,
    publicKeyValid: Boolean(m.publicKey),
    signingKeySet: Boolean(m.signingKeyFile),
    notesTokenSet: Boolean(m.writeTokenId && m.writeTokenSecret),
  };
  const reader = metricsReader();
  if (!pve.ok || !reader) return { ...base, cluster: "", reachable: false, guests: [] };
  const cluster = cleanCluster(pve.status.name);
  const guests = pve.guests.filter((g) => !g.template);
  const checks = await checkGuests(reader, guests, { cluster, publicKey: m.publicKey });
  const rows: MembershipGuestRow[] = guests.map((g) => {
    const c = checks.get(guestKey(g)) ?? { status: "unread" as const };
    return {
      id: `${g.node}-${g.kind}-${g.vmid}`,
      node: g.node,
      vmid: g.vmid,
      kind: g.kind,
      name: g.name || String(g.vmid),
      status: g.status,
      cpuPct: g.status === "running" && g.cpu != null ? g.cpu * 100 : null,
      memUsedGb: g.status === "running" && g.mem != null ? g.mem / 1024 ** 3 : null,
      memTotalGb: g.maxmem != null ? g.maxmem / 1024 ** 3 : null,
      member: c.status === "member",
      check: c.status,
      module: c.status === "member" ? c.claim.module : null,
      version: c.status === "member" ? c.claim.version : null,
      issuedAt: c.status === "member" ? c.claim.issuedAt : null,
      note:
        c.status === "invalid"
          ? MEMBER_REASON_TEXT[c.reason]
          : c.status === "unread"
            ? "Notes could not be read from Proxmox."
            : null,
    };
  });
  rows.sort((a, b) => a.vmid - b.vmid || a.node.localeCompare(b.node));
  return { ...base, cluster, reachable: true, guests: rows };
}

type Target = { node: string; vmid: number; kind: GuestKind; module?: string; version?: string };

export async function changeMembership(
  userId: string,
  op: "sign" | "revoke",
  targets: readonly Target[],
  grantId: string,
  now = new Date(),
): Promise<MembershipResult> {
  const m = readMemberEnv();
  if (!m.writeTokenId || !m.writeTokenSecret) throw new Error("The Proxmox notes token is not set on this server. Nothing was changed.");
  const pve = await readPveCluster();
  const reader = metricsReader();
  if (!pve.ok || !reader) throw new Error("Proxmox did not answer. Nothing was changed.");
  const cluster = cleanCluster(pve.status.name);
  const live = new Map(pve.guests.filter((g) => !g.template).map((g) => [`${g.node}:${g.vmid}`, g]));
  for (const t of targets) {
    const g = live.get(`${t.node}:${t.vmid}`);
    if (!g || g.kind !== t.kind) throw new Error(`Guest ${t.vmid} on ${t.node} is not in the cluster now. Nothing was changed.`);
    if (op === "sign") {
      if (!t.module || !validModuleName(t.module)) throw new Error(`Module name for ${t.vmid} must be lowercase letters, digits, dot, dash or underscore.`);
      if (!t.version || !validVersion(t.version)) throw new Error(`Version for ${t.vmid} is not valid.`);
    }
  }
  // Load and check the key before the grant is spent, so a missing key does not use it up.
  const key = op === "sign" ? await loadSigningKey(m) : null;
  const scope = membershipScope(op, targets);
  const { value, proof } = await inShopTransaction(async (q) =>
    commitMajorStep(q, userId, "cluster.membership", grantId, process.env, scope, async () => {
      const results: MembershipResult["results"] = [];
      for (const t of targets) {
        const cfg = await readGuestConfig(reader, t);
        if (!cfg.ok) {
          results.push({ node: t.node, vmid: t.vmid, ok: false, error: "Notes could not be read from Proxmox." });
          continue;
        }
        const next =
          op === "sign"
            ? withMemberLine(
                cfg.description,
                signMemberLine(
                  { cluster, vmid: t.vmid, kind: t.kind, module: t.module!, version: t.version!, issuedAt: now.toISOString() },
                  key!,
                ),
              )
            : stripMemberLines(cfg.description);
        if (op === "revoke" && next === cfg.description) {
          results.push({ node: t.node, vmid: t.vmid, ok: true, error: null });
          continue;
        }
        const wrote = await writeGuestNotes(reader.hosts, m, t, next, cfg.digest);
        results.push({ node: t.node, vmid: t.vmid, ok: wrote.ok, error: wrote.ok ? null : wrote.error });
      }
      const done = results.filter((r) => r.ok).map((r) => r.vmid);
      if (done.length) {
        const verb = op === "sign" ? "Signed CROK membership for" : "Revoked CROK membership for";
        await q(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [
          userId,
          `${verb} guest${done.length === 1 ? "" : "s"} ${done.join(", ")} on cluster ${cluster}.`,
        ]);
      }
      return results;
    }),
  );
  forgetMembership();
  return { ok: true, proof, results: value };
}
