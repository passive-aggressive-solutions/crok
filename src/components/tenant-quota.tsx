import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { decideTenantQuota, requestTenantQuota, type StorageTenantInfo } from "@/lib/storage-tenant";
import { bytesToGb, formatBytes } from "@/lib/storage-volumes-core";

/**
 * Phase 7, hosted mode only: the company storage quota per pool. Each row is one company
 * parent dataset; volumes are created inside it and must fit in its quota. Changes wait for
 * the owner's approval, then the host agent sets the ZFS quota. Nothing is ever deleted.
 */
export function TenantQuotaPanel({ info, isOwner }: { info: StorageTenantInfo; isOwner: boolean }) {
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const done = (next: StorageTenantInfo) => {
    setError("");
    qc.setQueryData(["storage-tenant"], next);
  };
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "Could not save");
  const ask = useMutation({
    mutationFn: (v: { node: string; pool: string; quotaGb: number }) => requestTenantQuota({ data: v }),
    onSuccess: done,
    onError: fail,
  });
  const decide = useMutation({
    mutationFn: (v: { node: string; pool: string; approve: boolean }) => decideTenantQuota({ data: v }),
    onSuccess: done,
    onError: fail,
  });
  if (!info.hosted) return null;
  return (
    <div className="grid gap-2" data-testid="tenant-quota">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">Company storage</h3>
      <p className="text-xs text-muted">
        Your company's total space on each kind of storage. Every volume is created inside it and has to fit.
        Changes wait for the owner's approval.
      </p>
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {info.parents.map((p) => {
          const key = `${p.node}|${p.pool}`;
          const busy = ["requested", "approved", "running"].includes(p.jobStatus);
          const gb = sizes[key] ?? String(Math.round(bytesToGb(p.quotaBytes ?? p.wantQuotaBytes ?? 500 * 1024 ** 3)));
          const label = p.label.split(" (")[0];
          return (
            <li key={key} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm" data-testid="tenant-quota-row">
              <span className="min-w-0 flex-1 truncate" title={p.message}>
                {label} · {p.status === "ready" ? `quota ${formatBytes(p.quotaBytes)} · volumes reserve ${formatBytes(p.reservedBytes)} · used ${formatBytes(p.usedBytes)}` : "not set up yet"}
                {p.jobStatus && p.jobStatus !== "done" ? ` · change to ${formatBytes(p.wantQuotaBytes)} ${p.jobStatus}` : ""}
                {p.jobStatus === "failed" && p.message ? ` · ${p.message}` : ""}
              </span>
              {p.jobStatus === "requested" && isOwner ? (
                <>
                  <Button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ node: p.node, pool: p.pool, approve: true })}>Approve</Button>
                  <Button type="button" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ node: p.node, pool: p.pool, approve: false })}>Reject</Button>
                </>
              ) : busy ? (
                <span className="text-xs text-muted">{p.jobStatus === "requested" ? "Waiting for the owner" : "Change waiting"}</span>
              ) : (
                <>
                  <Input aria-label={`Company quota GB for ${label}`} className="w-24" type="number" min={1} value={gb} onChange={(e) => setSizes({ ...sizes, [key]: e.target.value })} />
                  <span className="text-xs text-muted">GB</span>
                  <Button type="button" variant="secondary" disabled={ask.isPending} onClick={() => ask.mutate({ node: p.node, pool: p.pool, quotaGb: Number(gb) })}>
                    {p.status === "ready" ? "Ask to change" : "Ask to set up"}
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
