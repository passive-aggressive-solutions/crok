/**
 * Diagnostics > Cluster, software owner only: the "Show non-CROK guests" switch and the
 * CROK membership list (sign or revoke the signed notes line on chosen guests).
 * Everyone else never renders this, and the server function refuses them (403).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { StepUpButton } from "@/components/step-up-button";
import { Input } from "@/components/ui/input";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { cn } from "@/lib/cn";
import { membershipScope } from "@/lib/guest-membership-rules";
import {
  getGuestMembership,
  revokeGuestMembers,
  signGuestMembers,
  type MembershipGuestRow,
  type MembershipResult,
} from "@/lib/guest-membership";
import { useShowNonCrokGuests } from "@/lib/guest-visibility-pref";

function defaultModule(name: string): string {
  const t = name.toLowerCase().replace(/^crok[-_.]?/, "").replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "");
  return t.slice(0, 48) || "module";
}

function gb(v: number | null): string {
  return v == null ? "—" : v >= 10 ? `${v.toFixed(0)} GB` : `${v.toFixed(1)} GB`;
}

function checkText(row: MembershipGuestRow): string {
  if (row.check === "member") return `Member · ${row.module} ${row.version}`;
  if (row.check === "missing") return "Unsigned";
  if (row.check === "unread") return "Notes unreadable";
  return "Invalid line";
}

function Chip({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={cn(
        "rounded-sm border px-1.5 py-0.5 font-mono text-[10px]",
        ok ? "border-ok/40 text-ok" : "border-warn/40 text-warn",
      )}
    >
      {ok ? "✓" : "!"} {label}
    </span>
  );
}

export function NonCrokGuestCard({ row }: { row: MembershipGuestRow }) {
  const running = row.status === "running";
  return (
    <div
      data-testid="non-crok-guest"
      className="rounded-sm border border-dashed border-warn/60 bg-bg p-2 opacity-90"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="truncate text-sm font-medium" title={row.name}>{row.name}</p>
        <span className="shrink-0 rounded-sm bg-warn/15 px-1 text-[10px] font-semibold uppercase text-warn">
          Non-CROK
        </span>
      </div>
      <p className="font-mono text-[10px] text-subtle">
        {row.kind === "qemu" ? "VM" : "CT"} {row.vmid} · {row.node} · {row.status}
      </p>
      {running ? (
        <p className="mt-1 font-mono text-[10px] text-muted">
          CPU {row.cpuPct != null ? `${row.cpuPct.toFixed(1)}%` : "—"} · RAM {gb(row.memUsedGb)} / {gb(row.memTotalGb)}
        </p>
      ) : null}
      <p className="mt-1 text-[10px] text-warn">{row.note ?? checkText(row)}</p>
    </div>
  );
}

export function GuestMembershipCard() {
  const qc = useQueryClient();
  const [showNon, setShowNon] = useShowNonCrokGuests();
  const q = useQuery({ queryKey: ["guest-membership"], queryFn: () => getGuestMembership(), retry: false, staleTime: 30_000 });
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [modules, setModules] = useState<Record<string, string>>({});
  const [versions, setVersions] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [openList, setOpenList] = useState(false);
  const rows = useMemo(() => q.data?.guests ?? [], [q.data]);
  const nonMembers = rows.filter((r) => !r.member);
  const selected = useMemo(() => rows.filter((r) => picked[r.id]), [rows, picked]);
  const targets = selected.map((r) => ({
    node: r.node,
    vmid: r.vmid,
    kind: r.kind,
    module: modules[r.id] ?? r.module ?? defaultModule(r.name),
    version: versions[r.id] ?? r.version ?? "1",
  }));

  const done = async (res: MembershipResult, verb: string, grantId: string) => {
    const bad = res.results.filter((r) => !r.ok);
    const good = res.results.length - bad.length;
    const business = `${verb} ${good} guest${good === 1 ? "" : "s"}.${bad.length ? ` ${bad.map((b) => `${b.vmid}: ${b.error}`).join(" ")}` : ""}`;
    setMessage(majorCommitNote(grantId, res.proof, business).text);
    setPicked({});
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["guest-membership"] }),
      qc.invalidateQueries({ queryKey: ["infrastructure"] }),
      qc.invalidateQueries({ queryKey: ["pipeline-hosts"] }),
    ]);
  };
  const sign = useMutation({
    mutationFn: (grantId: string) => signGuestMembers({ data: { targets, grantId } }),
    onSuccess: (res, grantId) => done(res, "Signed", grantId),
    onError: (err) => setMessage(err instanceof Error ? err.message : "Signing failed. Nothing was changed."),
  });
  const revoke = useMutation({
    mutationFn: (grantId: string) => revokeGuestMembers({ data: { targets, grantId } }),
    onSuccess: (res, grantId) => done(res, "Revoked", grantId),
    onError: (err) => setMessage(err instanceof Error ? err.message : "Revoke failed. Nothing was changed."),
  });
  const busy = sign.isPending || revoke.isPending;
  const d = q.data;
  const canSign = Boolean(d?.publicKeyValid && d?.signingKeySet && d?.notesTokenSet);

  return (
    <div className="mt-4 rounded-sm border border-border bg-bg p-3" data-testid="guest-membership-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
          CROK membership · owner only
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={showNon}
          data-testid="show-non-crok-guests"
          onClick={() => setShowNon(!showNon)}
          className={cn(
            "h-8 rounded-sm border px-3 text-sm",
            showNon ? "border-warn/60 bg-warn/10 text-fg" : "border-border text-muted",
          )}
        >
          Show non-CROK guests: {showNon ? "on" : "off"}
        </button>
      </div>
      {q.isPending ? <p className="mt-2 text-xs text-muted">Checking guest notes…</p> : null}
      {q.error ? <p className="mt-2 text-xs text-danger">Membership could not be read.</p> : null}
      {d ? (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Chip ok={d.publicKeyValid} label={d.publicKeySet && !d.publicKeyValid ? "public key invalid" : "public key"} />
            <Chip ok={d.signingKeySet} label="signing key file" />
            <Chip ok={d.notesTokenSet} label="Proxmox notes token" />
            {d.cluster ? <span className="font-mono text-[10px] text-subtle">cluster {d.cluster}</span> : null}
          </div>
          <p className="mt-2 text-xs text-muted">
            Only guests whose Proxmox notes carry a line signed by this install are listed for other people.
            {` ${rows.filter((r) => r.member).length} of ${rows.length} guests are members.`}
          </p>
          {showNon ? (
            nonMembers.length ? (
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                {nonMembers.map((r) => (
                  <NonCrokGuestCard key={r.id} row={r} />
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted">Every guest is a CROK member.</p>
            )
          ) : null}
          <button
            type="button"
            className="mt-3 text-xs font-medium text-fg underline-offset-2 hover:underline"
            aria-expanded={openList}
            data-testid="guest-membership-manage"
            onClick={() => setOpenList((v) => !v)}
          >
            {openList ? "Hide sign and revoke" : "Sign or revoke guests…"}
          </button>
          {openList ? (
            <div className="mt-2">
              {!canSign ? (
                <p className="mb-2 text-xs text-warn">
                  Signing needs the public key, the signing key file, and the Proxmox notes token on this server. Revoke needs the notes token.
                </p>
              ) : null}
              <div className="min-w-0 overflow-x-auto">
                <table className="w-full min-w-[40rem] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border text-left text-[10px] uppercase tracking-[0.14em] text-muted">
                      <th className="px-2 py-1 font-medium">Pick</th>
                      <th className="px-2 py-1 font-medium">Guest</th>
                      <th className="px-2 py-1 font-medium">Membership</th>
                      <th className="px-2 py-1 font-medium">Module</th>
                      <th className="px-2 py-1 font-medium">Version</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-b border-border" data-testid="guest-membership-row">
                        <td className="px-2 py-1">
                          <input
                            type="checkbox"
                            aria-label={`Pick ${r.vmid}`}
                            checked={Boolean(picked[r.id])}
                            onChange={(e) => setPicked((p) => ({ ...p, [r.id]: e.target.checked }))}
                          />
                        </td>
                        <td className="px-2 py-1">
                          <span className="font-mono">{r.kind === "qemu" ? "VM" : "CT"} {r.vmid}</span> {r.name}
                          <span className="block text-[10px] text-subtle">{r.node} · {r.status}</span>
                        </td>
                        <td className={cn("px-2 py-1", r.member ? "text-ok" : r.check === "invalid" ? "text-danger" : "text-warn")}>
                          {checkText(r)}
                          {r.note ? <span className="block text-[10px] text-muted">{r.note}</span> : null}
                        </td>
                        <td className="px-2 py-1">
                          <Input
                            className="h-7 w-28"
                            aria-label={`Module for ${r.vmid}`}
                            value={modules[r.id] ?? r.module ?? defaultModule(r.name)}
                            onChange={(e) => setModules((m) => ({ ...m, [r.id]: e.target.value.toLowerCase() }))}
                          />
                        </td>
                        <td className="px-2 py-1">
                          <Input
                            className="h-7 w-16"
                            aria-label={`Version for ${r.vmid}`}
                            value={versions[r.id] ?? r.version ?? "1"}
                            onChange={(e) => setVersions((v) => ({ ...v, [r.id]: e.target.value }))}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-2 flex flex-wrap items-start gap-2">
                <StepUpButton
                  label={`Sign ${selected.length || ""} selected`.replace("  ", " ")}
                  action="cluster.membership"
                  scope={membershipScope("sign", targets)}
                  idPrefix="guest-member-sign"
                  ready={selected.length > 0 && canSign}
                  busy={busy}
                  onGranted={(grantId) => sign.mutate(grantId)}
                />
                <StepUpButton
                  label={`Revoke ${selected.length || ""} selected`.replace("  ", " ")}
                  action="cluster.membership"
                  scope={membershipScope("revoke", targets)}
                  idPrefix="guest-member-revoke"
                  ready={selected.length > 0 && d.notesTokenSet}
                  busy={busy}
                  danger
                  onGranted={(grantId) => revoke.mutate(grantId)}
                />
              </div>
              <p className="mt-1 text-[10px] text-subtle">
                Signing writes one line to each guest's Proxmox notes. Revoking removes it. Both ask for your passkey (or another enrolled method) first.
              </p>
            </div>
          ) : null}
          {message ? <p className="mt-2 text-xs text-fg" role="status">{message}</p> : null}
        </>
      ) : null}
    </div>
  );
}
