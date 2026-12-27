import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { PaneModal } from "@/components/ui/pane-frame";
import { APPROVALS_COUNT_KEY, ApprovalChip } from "@/components/approval-chip";
import { Button } from "@/components/ui/button";
import { PurchaseQueue } from "@/components/purchase-queue";
import { EstimateSignoffQueue } from "@/components/estimate-signoff-queue";
import { PtoQueue } from "@/components/pto-queue";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { getApprovalCopy } from "@/lib/approval-copy";
import { approveItems, getApprovals, rejectApproval, reopenApproval } from "@/lib/approvals";
import { isApprovalCopy } from "@/lib/approval-route-core";
import type { ItemRef, QueueItem } from "@/lib/approvals-core";
import { PHONE_TAPS } from "@/lib/tap";

/**
 * Approvals: submitted timesheets (whole weeks) and receipts wait here for the submitter's
 * supervisor (owners and admins when no supervisor is set) before accounting posts them.
 */
export const Route = createFileRoute("/approvals/")({
  validateSearch: (search: Record<string, unknown>): {
    tab?: Tab;
    copy?: "1";
    kind?: "timesheet" | "receipt" | "purchase" | "estimate" | "pto" | "work_order" | "ncr" | "stock_adjust";
    id?: number;
    who?: string;
    week?: string;
  } => {
    const tab = search.tab === "week" || search.tab === "receipt" || search.tab === "purchase" || search.tab === "estimate" || search.tab === "pto" || search.tab === "shop" ? search.tab : undefined;
    const kind = search.kind === "timesheet" || search.kind === "receipt" || search.kind === "purchase" || search.kind === "estimate" || search.kind === "pto" || search.kind === "work_order" || search.kind === "ncr" || search.kind === "stock_adjust" ? search.kind : undefined;
    const id = Number(search.id);
    return {
      tab,
      copy: search.copy === "1" ? "1" : undefined,
      kind,
      id: Number.isInteger(id) && id > 0 ? id : undefined,
      who: typeof search.who === "string" ? search.who : undefined,
      week: typeof search.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.week) ? search.week : undefined,
    };
  },
  component: ApprovalsPage,
});

type Tab = "week" | "receipt" | "purchase" | "estimate" | "pto" | "shop";
type View = "pending" | "approved" | "rejected";

const TABS = ["week", "receipt", "shop", "purchase", "estimate", "pto"] as const;
const TAB_KEY = "crok.approvals.tab";

function rememberedTab(): Tab | undefined {
  try {
    const v = localStorage.getItem(TAB_KEY);
    return (TABS as readonly string[]).includes(v ?? "") ? (v as Tab) : undefined;
  } catch {
    return undefined;
  }
}

function rememberTab(tab: Tab) {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* private mode */
  }
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) => (iso ? String(iso).slice(0, 10) : "");

function ApprovalsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const searchTab = search.tab;
  const copyMode = isApprovalCopy(search);
  const [tab, setTab] = useState<Tab>(searchTab ?? rememberedTab() ?? "week");
  useEffect(() => {
    if (copyMode) return;
    if (searchTab) {
      setTab(searchTab);
      rememberTab(searchTab);
      return;
    }
    const saved = rememberedTab();
    if (!saved) return;
    setTab(saved);
    void navigate({ to: "/approvals", search: { tab: saved }, replace: true });
  }, [searchTab, navigate, copyMode]);
  const [view, setView] = useState<View>("pending");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [acting, setActing] = useState<{ item: QueueItem; mode: "reject" | "reopen" } | null>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const q = useQuery({ queryKey: ["approvals", view], queryFn: () => getApprovals({ data: { view } }) });
  const all = q.data?.items ?? [];
  const laneOf = (kind: QueueItem["kind"]) => (kind === "week" ? "week" : kind === "work_order" || kind === "ncr" || kind === "stock_adjust" ? "shop" : "receipt");
  const items = tab === "week" || tab === "receipt" || tab === "shop" ? all.filter((i) => laneOf(i.kind) === tab) : [];
  const counts = {
    week: all.filter((i) => i.kind === "week").length,
    receipt: all.filter((i) => i.kind === "x" || i.kind === "a").length,
    shop: all.filter((i) => i.kind === "work_order" || i.kind === "ncr" || i.kind === "stock_adjust").length,
  };

  const refresh = () => {
    setPicked(new Set());
    void qc.invalidateQueries({ queryKey: ["approvals"] });
    void qc.invalidateQueries({ queryKey: APPROVALS_COUNT_KEY });
  };
  const approve = useMutation({
    retry: false,
    mutationFn: (refs: ItemRef[]) => approveItems({ data: { items: refs } }),
    onSuccess: (r) => {
      setError(r.failed.length ? r.failed.map((f) => f.error).join(" ") : "");
      setNote(`${r.approved} approved.`);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not approve"),
  });
  const decide = useMutation({
    mutationFn: (p: { item: ItemRef; reason: string; mode: "reject" | "reopen" }) =>
      p.mode === "reject" ? rejectApproval({ data: { item: p.item, reason: p.reason } }) : reopenApproval({ data: { item: p.item, reason: p.reason } }),
    onSuccess: (_r, p) => {
      setNote(p.mode === "reject" ? "Rejected and sent back." : "Reopened. Its ledger entries were reversed.");
      setError("");
      setActing(null);
      setReason("");
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });

  const selectable = items.filter((i) => i.canApprove);
  const allPicked = selectable.length > 0 && selectable.every((i) => picked.has(i.key));
  const toggle = (key: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (copyMode) {
    return (
      <AppShell>
        <ApprovalCopy search={search} />
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className={cn("mx-auto grid w-full min-w-0 max-w-4xl gap-4 overflow-x-clip", PHONE_TAPS)} data-testid="approvals">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">Approvals</h1>
          <p className="mt-1 text-sm text-muted">
            Timesheets, expenses, work orders, nonconformance close-out, and vacation requests wait for a manager. Owners and admins can still approve. A work order release waits only when that approval is on, and only at or above its dollar threshold. Purchases wait for the job's Project Manager, and large estimates for a sign-off, and those people must be managers too unless they are an owner or admin. Nobody approves their own time, receipt, purchase, PTO, work order, nonconformance, or a reimbursement paid to them. Purchasing fulfills an order only after it is approved.
          </p>
          <p className="mt-1 text-sm">
            <a className="text-muted underline hover:text-fg" href="/approvals/settings">Approval settings</a>
          </p>
        </div>
        {q.data && !q.data.ready ? (
          <p className="rounded-xl border border-border bg-surface p-4 text-sm text-muted">
            Approvals are not set up on this deployment yet. They turn on when this change reaches production.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Kind" className="flex gap-1">
            {(["week", "receipt", "shop", "purchase", "estimate", "pto"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => {
                  setTab(t);
                  setPicked(new Set());
                  rememberTab(t);
                  void navigate({ to: "/approvals", search: { tab: t }, replace: true });
                }}
                className={cn("h-10 rounded-sm px-3 text-sm font-medium sm:h-9", tab === t ? "bg-raised text-fg" : "text-muted hover:text-fg")}
              >
                {t === "week" ? "Timesheets" : t === "receipt" ? "Expenses" : t === "shop" ? "Shop" : t === "purchase" ? "Purchases" : t === "pto" ? "PTO" : "Estimates"} {(t === "week" || t === "receipt" || t === "shop") && view === "pending" && counts[t] ? <span className="ml-1 rounded-full bg-primary px-1.5 text-[11px] text-primary-fg">{counts[t]}</span> : null}
              </button>
            ))}
          </div>
          {tab === "purchase" || tab === "estimate" || tab === "pto" ? null : (
          <div className="ml-auto flex gap-1" aria-label="Status">
            {(["pending", "approved", "rejected"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => { setView(v); setPicked(new Set()); }}
                className={cn("h-10 rounded-sm px-3 text-xs font-medium sm:h-8", view === v ? "bg-raised text-fg" : "text-muted hover:text-fg")}
              >
                {v === "pending" ? "To approve" : v === "approved" ? "Approved" : "Rejected"}
              </button>
            ))}
          </div>
          )}
        </div>

        {tab === "purchase" ? <PurchaseQueue /> : tab === "estimate" ? <EstimateSignoffQueue /> : tab === "pto" ? <PtoQueue /> : (
        <>
        {view === "pending" && selectable.length ? (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-6 shrink-0"
                checked={allPicked}
                onChange={() => setPicked(allPicked ? new Set() : new Set(selectable.map((i) => i.key)))}
              />
              Select all
            </label>
            <Button
              type="button"
              size="sm"
              disabled={!picked.size || approve.isPending}
              onClick={() => approve.mutate(selectable.filter((i) => picked.has(i.key)).map((i) => i.ref))}
            >
              Approve {picked.size || ""} selected
            </Button>
          </div>
        ) : null}
        {note ? <p className="text-sm text-muted" role="status">{note}</p> : null}
        {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}

        <ul className="min-w-0 max-w-full divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface" data-testid="approvals-list">
          {q.isPending ? <li className="px-4 py-8 text-sm text-muted">Loading…</li> : null}
          {!q.isPending && items.length === 0 ? (
            <li className="px-4 py-8 text-sm text-muted">
              {view === "pending" ? "Nothing waiting on you." : view === "approved" ? "No approvals yet." : "Nothing rejected."}
            </li>
          ) : null}
          {items.map((i) => (
            <li key={i.key} className="grid min-w-0 max-w-full gap-2 overflow-hidden px-3 py-3 sm:px-4" data-testid="approval-item">
              <div className="flex min-w-0 max-w-full flex-wrap items-start gap-3">
                {view === "pending" ? (
                  <input
                    type="checkbox"
                    className="mt-1 size-6 shrink-0"
                    aria-label={`Select ${i.title} for ${i.name}`}
                    checked={picked.has(i.key)}
                    onChange={() => toggle(i.key)}
                  />
                ) : null}
                <div className="min-w-0 w-full flex-1 basis-full sm:basis-0">
                  <p className="break-words text-sm font-medium [overflow-wrap:anywhere]">
                    {i.name} · {i.title}
                  </p>
                  <p className="break-words text-xs text-muted [overflow-wrap:anywhere]">
                    {[i.detail, i.kind === "week" ? `submitted ${day(i.submittedAt)}` : day(i.date), i.supervisor ? `supervisor ${i.supervisor}` : "no supervisor"]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {i.status !== "pending" ? (
                    <p className="break-words text-xs text-muted [overflow-wrap:anywhere]">
                      {i.status === "approved" ? "Approved" : "Rejected"} by {i.decidedBy || "—"} {day(i.decidedAt)}
                      {i.rejectReason ? `: ${i.rejectReason}` : ""}
                    </p>
                  ) : null}
                  <ReceiptPhoto item={i} />
                </div>
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  {i.kind === "week" ? <span className="font-mono text-sm">{i.hours} h</span> : i.kind === "ncr" || i.kind === "stock_adjust" ? null : <span className="font-mono text-sm tabular-nums">{money(i.amount)}</span>}
                  <ApprovalChip status={i.status} reason={i.rejectReason} />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {i.canApprove ? (
                  <>
                    <Button type="button" size="sm" className="min-h-11" disabled={approve.isPending} onClick={() => approve.mutate([i.ref])}>
                      Approve
                    </Button>
                    <Button type="button" size="sm" className="min-h-11" variant="secondary" onClick={() => { setActing({ item: i, mode: "reject" }); setReason(""); }}>
                      Reject
                    </Button>
                  </>
                ) : null}
                {i.canReopen ? (
                  <Button type="button" size="sm" variant="secondary" onClick={() => { setActing({ item: i, mode: "reopen" }); setReason(""); }}>
                    Reopen
                  </Button>
                ) : null}
              </div>
              {acting?.item.key === i.key ? (
                <form
                  className="grid gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    decide.mutate({ item: i.ref, reason, mode: acting.mode });
                  }}
                >
                  <Textarea
                    autoFocus
                    rows={2}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={acting.mode === "reject" ? "What needs fixing? The submitter sees this." : "Why reopen? This is logged and reverses the ledger entry."}
                    aria-label={acting.mode === "reject" ? "Reason for rejecting" : "Reason for reopening"}
                  />
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" variant="danger" disabled={reason.trim().length < 3 || decide.isPending}>
                      {acting.mode === "reject" ? "Reject and send back" : "Reopen"}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setActing(null)}>
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
        </>
        )}
      </div>
    </AppShell>
  );
}

function ApprovalCopy({
  search,
}: {
  search: { kind?: "timesheet" | "receipt" | "purchase" | "estimate" | "pto" | "work_order" | "ncr" | "stock_adjust"; id?: number; who?: string; week?: string };
}) {
  const q = useQuery({
    queryKey: ["approval-copy", search.kind, search.id, search.who, search.week],
    queryFn: () => getApprovalCopy({ data: { kind: search.kind ?? "estimate", id: search.id, who: search.who, week: search.week } }),
    enabled: Boolean(search.kind),
  });
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-3" data-testid="approval-copy">
      <h1 className="font-display text-3xl font-semibold tracking-tight">Approval copy</h1>
      <p className="text-sm text-muted">
        This is a test copy. You can read it. You cannot approve it here. Sign in with your own account.
      </p>
      {!search.kind ? <p className="text-sm text-danger">This copy link is missing the approval.</p> : null}
      {q.isPending && search.kind ? <p className="text-sm text-muted">Loading…</p> : null}
      {q.isError ? <p className="text-sm text-danger" role="alert">{q.error instanceof Error ? q.error.message : "Could not open that copy"}</p> : null}
      {q.data ? (
        <section className="rounded-xl border border-border bg-surface p-4">
          <p className="text-sm font-medium">{q.data.title}</p>
          <p className="mt-1 text-sm text-muted">{q.data.detail}</p>
          <p className="mt-1 text-xs uppercase tracking-wide text-muted">{q.data.status}</p>
        </section>
      ) : null}
      <p>
        <a className="text-sm text-muted underline" href="/approvals">Back to approvals</a>
      </p>
    </div>
  );
}

/** Thumbnail of the receipt on an approval card. Tap opens it full size. PDFs open in a new tab. */
function ReceiptPhoto({ item }: { item: QueueItem }) {
  const [open, setOpen] = useState(false);
  if (item.kind === "week" || !item.documentId) return null;
  const src = `/api/approval-file?doc=${item.documentId}`;
  const pdf = /\.pdf$/i.test(item.filename);
  if (pdf) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-11 items-center text-sm underline">
        Open receipt
      </a>
    );
  }
  return (
    <>
      <button type="button" className="mt-2 inline-flex min-h-11 min-w-11 items-center" onClick={() => setOpen(true)} aria-label="Open receipt photo">
        <img src={src} alt="" className="h-16 w-16 rounded-md border border-border object-cover" />
      </button>
      {open ? (
        <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label="Receipt photo" onClick={() => setOpen(false)}>
          <img src={src} alt={item.filename || "Receipt"} className="max-h-[80vh] max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
        </PaneModal>
      ) : null}
    </>
  );
}
