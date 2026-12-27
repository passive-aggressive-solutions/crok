import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, ShieldOff } from "lucide-react";
import { useState } from "react";
import {
  showcaseCompanyOptions,
  showcaseLinkCreate,
  showcaseLinkList,
  showcaseLinkRevoke,
} from "@/lib/showcase";

const EXPIRY_OPTIONS = [
  { label: "1 day", hours: 24 },
  { label: "7 days", hours: 168 },
  { label: "14 days", hours: 336 },
  { label: "30 days", hours: 720 },
  { label: "90 days", hours: 2160 },
] as const;

function formatLocalDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Software-owner UI in CROKPIT for creating and revoking per-company read-only showcase links. */
export function ShowcaseLinksPane() {
  const qc = useQueryClient();
  const [shopId, setShopId] = useState("");
  const [label, setLabel] = useState("");
  const [hours, setHours] = useState<number>(168);
  const [createdUrl, setCreatedUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const companiesQ = useQuery({
    queryKey: ["showcase-companies"],
    queryFn: () => showcaseCompanyOptions(),
    staleTime: 60_000,
  });

  const linksQ = useQuery({
    queryKey: ["showcase-links"],
    queryFn: () => showcaseLinkList(),
    staleTime: 15_000,
  });

  const effectiveShopId = shopId || companiesQ.data?.[0]?.shopId || "";

  const createMut = useMutation({
    mutationFn: () =>
      showcaseLinkCreate({
        data: {
          shopId: effectiveShopId,
          label: label.trim(),
          hours,
        },
      }),
    onSuccess: async (res) => {
      setError("");
      setLabel("");
      setCopied(false);
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      setCreatedUrl(`${origin}${res.path}`);
      await qc.invalidateQueries({ queryKey: ["showcase-links"] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Could not create showcase link.");
    },
  });

  const revokeMut = useMutation({
    mutationFn: (id: string) => showcaseLinkRevoke({ data: { id } }),
    onSuccess: async () => {
      setError("");
      await qc.invalidateQueries({ queryKey: ["showcase-links"] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Could not revoke showcase link.");
    },
  });

  const copyCreated = async () => {
    if (!createdUrl) return;
    try {
      await navigator.clipboard.writeText(createdUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="mx-auto flex max-w-4xl flex-col gap-4" data-testid="showcase-links-pane">
      <div className="rounded-md border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Link2 aria-hidden className="size-4 text-primary" />
          <h1 className="text-base font-semibold text-fg">Showcase Links</h1>
        </div>
        <p className="mt-1 text-xs text-muted">
          Create expiring, revocable read-only links locked to a single company. Visitors can explore every enabled
          module inside that company without changing data or seeing other companies.
        </p>

        <form
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-12"
          onSubmit={(e) => {
            e.preventDefault();
            if (!effectiveShopId) return;
            createMut.mutate();
          }}
        >
          <label className="flex flex-col gap-1 sm:col-span-4">
            <span className="text-xs font-medium text-muted">Company</span>
            <select
              value={effectiveShopId}
              onChange={(e) => setShopId(e.target.value)}
              disabled={companiesQ.isPending || createMut.isPending}
              className="h-9 rounded-sm border border-border bg-bg px-2 text-sm text-fg"
              data-testid="showcase-company-select"
            >
              {(companiesQ.data ?? []).map((c) => (
                <option key={c.shopId} value={c.shopId}>
                  {c.name} · {c.shopId}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 sm:col-span-4">
            <span className="text-xs font-medium text-muted">Label (optional)</span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={120}
              placeholder="e.g. Candidate preview"
              className="h-9 rounded-sm border border-border bg-bg px-2 text-sm text-fg"
              data-testid="showcase-label-input"
            />
          </label>

          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className="text-xs font-medium text-muted">Expires in</span>
            <select
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
              className="h-9 rounded-sm border border-border bg-bg px-2 text-sm text-fg"
              data-testid="showcase-expiry-select"
            >
              {EXPIRY_OPTIONS.map((opt) => (
                <option key={opt.hours} value={opt.hours}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-end sm:col-span-2">
            <button
              type="submit"
              disabled={!effectiveShopId || createMut.isPending}
              className="h-9 w-full rounded-sm bg-primary px-3 text-sm font-medium text-white disabled:opacity-50"
              data-testid="showcase-create-btn"
            >
              {createMut.isPending ? "Creating…" : "Create link"}
            </button>
          </div>
        </form>

        {error ? (
          <p className="mt-3 text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}

        {createdUrl ? (
          <div
            data-testid="showcase-created-url"
            className="mt-4 flex flex-col gap-2 rounded-sm border border-primary/40 bg-raised p-3"
          >
            <p className="text-xs font-medium text-fg">
              Link ready — copy it now. Only its hash is stored, so it will not be shown again.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={createdUrl}
                className="h-8 min-w-0 flex-1 rounded-sm border border-border bg-bg px-2 font-mono text-xs text-fg"
              />
              <button
                type="button"
                onClick={() => void copyCreated()}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-sm border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-bg"
              >
                {copied ? <Check aria-hidden className="size-3.5 text-primary" /> : <Copy aria-hidden className="size-3.5" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="rounded-md border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-fg">Existing links</h2>
        {linksQ.isPending ? (
          <p className="mt-3 text-xs text-muted">Loading links…</p>
        ) : !linksQ.data?.length ? (
          <p className="mt-3 text-xs text-muted">No showcase links created yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted">
                  <th className="py-1.5 pr-3 font-medium">Company</th>
                  <th className="py-1.5 pr-3 font-medium">Label</th>
                  <th className="py-1.5 pr-3 font-medium">Status</th>
                  <th className="py-1.5 pr-3 font-medium">Visits</th>
                  <th className="py-1.5 pr-3 font-medium">Last visit</th>
                  <th className="py-1.5 pr-3 font-medium">Expires</th>
                  <th className="py-1.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {linksQ.data.map((link) => (
                  <tr key={link.id} className="border-b border-border/60 last:border-b-0">
                    <td className="py-2 pr-3 font-medium text-fg">
                      {link.shopName} <span className="text-muted">· {link.shopId}</span>
                    </td>
                    <td className="py-2 pr-3 text-fg">{link.label || <span className="text-muted">—</span>}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={
                          link.status === "active"
                            ? "rounded-sm bg-primary/15 px-1.5 py-0.5 font-medium text-primary"
                            : "rounded-sm bg-raised px-1.5 py-0.5 text-muted"
                        }
                      >
                        {link.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-fg">{link.visits}</td>
                    <td className="py-2 pr-3 text-muted">{formatLocalDate(link.lastVisitAt)}</td>
                    <td className="py-2 pr-3 text-muted">{formatLocalDate(link.expiresAt)}</td>
                    <td className="py-2 text-right">
                      {link.status === "active" ? (
                        <button
                          type="button"
                          disabled={revokeMut.isPending}
                          onClick={() => revokeMut.mutate(link.id)}
                          className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-xs text-fg hover:bg-raised disabled:opacity-50"
                          data-testid={`showcase-revoke-${link.id}`}
                        >
                          <ShieldOff aria-hidden className="size-3" />
                          Revoke
                        </button>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
