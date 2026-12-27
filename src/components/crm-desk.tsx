import * as Dialog from "@radix-ui/react-dialog";
import { usePaneHost } from "@/components/ui/pane-frame";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  Check,
  ClipboardList,
  Handshake,
  MessageSquare,
  Phone,
  Plus,
  Search,
  StickyNote,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { DndContext, DragOverlay, closestCorners, useDroppable, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@/components/ui/button";
import { SortableList, useCrmSensors } from "@/components/crm-dnd";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  ACCOUNT_KINDS,
  ACCOUNT_KIND_LABEL,
  ACTIVITY_LABEL,
  DEMO_LEAD_SOURCE,
  LOSS_REASONS,
  OPEN_STAGES,
  STAGES,
  STAGE_LABEL,
  STAGE_PROBABILITY,
  TRADES,
  WIN_REASONS,
  type Account,
  type Activity,
  type ActivityKind,
  type Contact,
  type Opportunity,
  type Stage,
  type FollowUps,
} from "@/lib/crm-core";
import { CRM_MAIL_READY } from "@/lib/crm-mail";
import {
  addCrmActivity,
  deleteCrmAccount,
  deleteCrmActivity,
  deleteCrmContact,
  deleteCrmOpportunity,
  getCrmAccount,
  getCrmBoard,
  getCrmDashboard,
  getCrmFollowUps,
  getCrmOpportunity,
  linkCrmJob,
  moveCrmStage,
  placeCrmCard,
  reorderCrmContacts,
  reorderCrmTasks,
  getCrmClientWork,
  listCrmAssignees,
  saveCrmAccount,
  saveCrmContact,
  saveCrmOpportunity,
  setCrmTaskDone,
  type CrmBoard,
} from "@/lib/crm";
import { listClients } from "@/lib/clients";
import { ESTIMATE_CREATE_REQUIRED } from "@/lib/estimate-due";
import { createJob, searchJobs } from "@/lib/jobs";
import { formatMoney, moneyInput } from "@/lib/money";
import { PHONE_TAPS } from "@/lib/tap";
import { TestBadge } from "@/components/test-badge";

/**
 * CRM desk: pipeline Kanban (drag between stages), list, accounts, my
 * follow-ups and a dashboard; account and opportunity pages with an activity
 * timeline. All text renders as plain React text.
 */

export const CRM_VIEWS = ["pipeline", "list", "accounts", "followups", "dashboard"] as const;
export type CrmView = (typeof CRM_VIEWS)[number];
export type CrmSearch = { view?: CrmView; opp?: string; account?: string };

const VIEW_LABEL: Record<CrmView, string> = {
  pipeline: "Pipeline",
  list: "List",
  accounts: "Accounts",
  followups: "My follow-ups",
  dashboard: "Dashboard",
};

const STAGE_TONE: Record<Stage, string> = {
  lead: "border-border text-muted",
  quoted: "border-primary/50 text-primary",
  won: "border-ok/50 text-ok",
  lost: "border-border text-subtle",
};

const BOARD_KEY = ["crm-board"] as const;

const money0 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const shortMoney = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}k` : money0(n);

function dueLabel(ms: number | null, now = Date.now()): { text: string; tone: string } {
  if (ms == null) return { text: "No date", tone: "text-subtle" };
  const d = new Date(ms);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const days = Math.floor((d.getTime() - today.getTime()) / 86_400_000);
  const date = d.toLocaleDateString([], { month: "short", day: "numeric" });
  if (ms < now && days < 0) return { text: `Overdue · ${date}`, tone: "text-danger" };
  if (days === 0) return { text: "Today", tone: "text-warn" };
  if (days === 1) return { text: "Tomorrow", tone: "text-fg" };
  return { text: date, tone: "text-muted" };
}

function ago(ms: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function StageChip({ stage }: { stage: Stage }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium", STAGE_TONE[stage])}>
      {STAGE_LABEL[stage]}
    </span>
  );
}

function DemoTag() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warn/40 bg-warn/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-warn">
      Demo
    </span>
  );
}

/** A lead that came in through the public Try a demo page (Source = Demo). Not sample data. */
function DemoLeadTag() {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary"
      title="Signed up on the Try a demo page"
      data-testid="crm-demo-lead-tag"
    >
      Demo
    </span>
  );
}

function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("rounded-xl border border-border bg-surface p-3", className)}>{children}</section>;
}

function useCrmNav() {
  const navigate = useNavigate();
  return (search: CrmSearch) => void navigate({ to: "/crm", search });
}

function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="text-sm text-danger">{error instanceof Error ? error.message : String(error)}</p>;
}

// ------------------------------------------------------------------ desk

export function CrmDesk({ search }: { search: CrmSearch }) {
  const view: CrmView = search.view ?? "pipeline";
  const go = useCrmNav();
  const boardQ = useQuery({ queryKey: BOARD_KEY, queryFn: () => getCrmBoard(), staleTime: 10_000 });
  const [newOpp, setNewOpp] = useState<{ accountId?: string } | null>(null);
  const [newAccount, setNewAccount] = useState(false);

  if (boardQ.isPending) return <p className="text-sm text-muted">Loading CRM…</p>;
  if (boardQ.isError)
    return (
      <Panel className="mx-auto max-w-xl text-sm">
        <p className="font-medium">CRM could not open.</p>
        <ErrorLine error={boardQ.error} />
      </Panel>
    );
  const board = boardQ.data;
  const canEdit = board.me.canEdit;

  return (
    <div className={cn("grid min-w-0 gap-4", PHONE_TAPS)} data-testid="crm-desk">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-subtle">CROK</p>
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">CRM</h1>
          <p className="mt-0.5 text-sm text-muted">Accounts, contacts and the bid pipeline — before the estimate becomes a job.</p>
        </div>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => setNewAccount(true)} data-help="crm-new-account">
              <Building2 className="size-4" /> New account
            </Button>
            <Button size="sm" data-help="crm-new-opp" onClick={() => setNewOpp({})} disabled={board.accounts.length === 0} title={board.accounts.length ? "" : "Add an account first"}>
              <Plus className="size-4" /> New opportunity
            </Button>
          </div>
        ) : (
          <span className="text-xs text-muted">View only</span>
        )}
      </header>

      {search.opp ? (
        <OpportunityPage id={search.opp} board={board} />
      ) : search.account ? (
        <AccountPage id={search.account} board={board} onNewOpp={(accountId) => setNewOpp({ accountId })} />
      ) : (
        <>
          <nav aria-label="CRM views" data-help="crm-views" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
            {CRM_VIEWS.map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                onClick={() => go(v === "pipeline" ? {} : { view: v })}
                className={cn(
                  "h-9 shrink-0 rounded-md border px-3 text-sm whitespace-nowrap",
                  view === v ? "border-primary/40 bg-raised text-fg" : "border-border text-muted hover:text-fg",
                )}
              >
                {VIEW_LABEL[v]}
              </button>
            ))}
          </nav>
          {board.accounts.length === 0 && view !== "followups" && view !== "dashboard" ? (
            <EmptyState board={board} onNewAccount={() => setNewAccount(true)} />
          ) : null}
          {view === "pipeline" && board.accounts.length ? <PipelineView board={board} /> : null}
          {view === "list" && board.accounts.length ? <ListView board={board} /> : null}
          {view === "accounts" && board.accounts.length ? <AccountsView board={board} /> : null}
          {view === "followups" ? <FollowUpsView canEdit={canEdit} /> : null}
          {view === "dashboard" ? <DashboardView /> : null}
        </>
      )}

      {newOpp ? <OpportunityForm board={board} accountId={newOpp.accountId} onClose={() => setNewOpp(null)} /> : null}
      {newAccount ? <AccountForm onClose={() => setNewAccount(false)} /> : null}
    </div>
  );
}

function EmptyState({ board, onNewAccount }: { board: CrmBoard; onNewAccount: () => void }) {
  return (
    <Panel className="grid gap-2 py-8 text-center">
      <p className="font-medium">No accounts yet.</p>
      <p className="text-sm text-muted">
        Add the first customer or prospect you are chasing.
      </p>
      {board.me.canEdit ? (
        <div>
          <Button size="sm" onClick={onNewAccount}>
            <Building2 className="size-4" /> New account
          </Button>
        </div>
      ) : null}
    </Panel>
  );
}

// ------------------------------------------------------------------ pipeline

function useMoveStage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; stage: Stage; reason?: string; note?: string }) => moveCrmStage({ data: input }),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: BOARD_KEY });
      const prev = qc.getQueryData<CrmBoard>(BOARD_KEY);
      if (prev)
        qc.setQueryData<CrmBoard>(BOARD_KEY, {
          ...prev,
          opportunities: prev.opportunities.map((o) => (o.id === input.id ? { ...o, stage: input.stage } : o)),
        });
      return { prev };
    },
    onError: (_e, _i, ctx) => {
      if (ctx?.prev) qc.setQueryData(BOARD_KEY, ctx.prev);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
      void qc.invalidateQueries({ queryKey: ["crm"] });
    },
  });
}

function usePlaceCard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; stage: Stage; orderedIds: string[]; reason?: string; note?: string }) => placeCrmCard({ data: input }),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: BOARD_KEY });
      const prev = qc.getQueryData<CrmBoard>(BOARD_KEY);
      if (prev) {
        const pos = new Map(input.orderedIds.map((id, i) => [id, i + 1]));
        qc.setQueryData<CrmBoard>(BOARD_KEY, {
          ...prev,
          opportunities: prev.opportunities
            .map((o) => (o.id === input.id ? { ...o, stage: input.stage } : o))
            .map((o) => (pos.has(o.id) ? { ...o, position: pos.get(o.id)! } : o))
            .sort((a, b) => a.position - b.position),
        });
      }
      return { prev };
    },
    onError: (_e, _i, ctx) => {
      if (ctx?.prev) qc.setQueryData(BOARD_KEY, ctx.prev);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
      void qc.invalidateQueries({ queryKey: ["crm"] });
    },
  });
}

const COL = "col:";

function PipelineView({ board }: { board: CrmBoard }) {
  const place = usePlaceCard();
  const sensors = useCrmSensors();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ opp: Opportunity; stage: "won" | "lost"; orderedIds: string[] } | null>(null);
  const [mine, setMine] = useState(false);
  const opps = board.opportunities.filter((o) => !mine || o.ownerUserId === board.me.userId);
  const active = board.opportunities.find((o) => o.id === activeId) ?? null;

  function end(e: DragEndEvent) {
    setActiveId(null);
    if (!e.over || !board.me.canEdit) return;
    const o = board.opportunities.find((x) => x.id === String(e.active.id));
    if (!o) return;
    const overId = String(e.over.id);
    const overCard = board.opportunities.find((x) => x.id === overId);
    const stage = (overId.startsWith(COL) ? overId.slice(COL.length) : overCard?.stage) as Stage | undefined;
    if (!stage) return;
    // Positions cover the whole column (not only the "mine" filter) so nobody else's order is lost.
    const column = board.opportunities.filter((x) => x.stage === stage && x.id !== o.id).map((x) => x.id);
    let at = overCard && overCard.id !== o.id ? column.indexOf(overCard.id) : column.length;
    if (at < 0) at = column.length;
    if (overCard && o.stage === stage) {
      const before = board.opportunities.filter((x) => x.stage === stage).map((x) => x.id);
      if (before.indexOf(o.id) < before.indexOf(overCard.id)) at += 1;
    }
    column.splice(at, 0, o.id);
    if (o.stage === stage && column.join() === board.opportunities.filter((x) => x.stage === stage).map((x) => x.id).join()) return;
    if (o.stage !== stage && (stage === "won" || stage === "lost")) setClosing({ opp: o, stage, orderedIds: column });
    else place.mutate({ id: o.id, stage, orderedIds: column });
  }

  return (
    <div className="grid gap-2" data-help="crm-pipeline">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <p>
          {board.me.canEdit
            ? "Drag a card to another stage or up and down a column (on a phone, press and hold first). Won and Lost ask for a reason."
            : "View only."}
        </p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine
        </label>
      </div>
      <ErrorLine error={place.error} />
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={(e) => setActiveId(String(e.active.id))}
        onDragCancel={() => setActiveId(null)}
        onDragEnd={end}
      >
        <div
          className="-mx-1 grid snap-x snap-mandatory auto-cols-[minmax(15rem,85vw)] grid-flow-col gap-2 overflow-x-auto px-1 pb-2 sm:auto-cols-[minmax(13.5rem,1fr)] lg:grid-flow-row lg:grid-cols-4 lg:overflow-visible"
          data-testid="crm-kanban"
        >
          {STAGES.map((stage) => (
            <StageColumn key={stage} stage={stage} list={opps.filter((o) => o.stage === stage)} canEdit={board.me.canEdit} />
          ))}
        </div>
        <DragOverlay>{active ? <OppCardBody o={active} lifted /> : null}</DragOverlay>
      </DndContext>
      {closing ? (
        <CloseDialog
          opp={closing.opp}
          stage={closing.stage}
          onClose={() => setClosing(null)}
          onDone={(reason, note) => {
            place.mutate({ id: closing.opp.id, stage: closing.stage, orderedIds: closing.orderedIds, reason, note });
            setClosing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function StageColumn({ stage, list, canEdit }: { stage: Stage; list: Opportunity[]; canEdit: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: COL + stage });
  const total = list.reduce((n, o) => n + o.amount, 0);
  const weighted = list.reduce((n, o) => n + o.weighted, 0);
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-h-40 min-w-0 snap-start flex-col gap-2 rounded-xl border bg-bg/60 p-2 transition-colors",
        isOver ? "border-primary bg-primary/5" : "border-border",
      )}
      data-stage={stage}
    >
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h2 className="truncate text-sm font-semibold">{STAGE_LABEL[stage]}</h2>
        <span className="text-xs text-muted tabular-nums">{list.length}</span>
      </div>
      <p className="px-1 text-xs text-muted tabular-nums">
        {shortMoney(total)}
        {OPEN_STAGES.includes(stage) ? <span className="text-subtle"> · wtd {shortMoney(weighted)}</span> : null}
      </p>
      <SortableContext items={list.map((o) => o.id)} strategy={verticalListSortingStrategy} disabled={!canEdit}>
        {list.map((o) => (
          <OppCard key={o.id} o={o} canEdit={canEdit} />
        ))}
      </SortableContext>
      {list.length === 0 ? <p className="px-1 py-4 text-center text-xs text-subtle">Drop here</p> : null}
    </div>
  );
}

function OppCard({ o, canEdit }: { o: Opportunity; canEdit: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: o.id, disabled: !canEdit });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      className={cn(canEdit && "cursor-grab touch-manipulation active:cursor-grabbing", isDragging && "opacity-30")}
      data-testid="crm-card"
    >
      <Link to="/crm" search={{ opp: o.id }} className="block" draggable={false}>
        <OppCardBody o={o} />
      </Link>
    </div>
  );
}

function OppCardBody({ o, lifted }: { o: Opportunity; lifted?: boolean }) {
  const open = OPEN_STAGES.includes(o.stage);
  const due = dueLabel(o.nextTaskDue);
  return (
    <div
      className={cn(
        "grid min-w-0 gap-1 rounded-lg border border-border bg-surface p-2.5 text-left shadow-sm transition hover:border-border-strong",
        lifted && "rotate-1 border-primary shadow-lg",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="line-clamp-2 text-sm font-medium leading-snug">{o.name}</p>
        {o.isDemo ? <DemoTag /> : o.source === DEMO_LEAD_SOURCE ? <DemoLeadTag /> : null}
      </div>
      <p className="truncate text-xs text-muted">{o.accountName}</p>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold tabular-nums">{money0(o.amount)}</span>
        <span className="text-subtle tabular-nums">{o.effectiveProbability}%</span>
      </div>
      {o.jobNumber ? <p className="truncate text-[11px] text-primary">Proposal {o.jobNumber}</p> : null}
      {open ? (
        <p className={cn("flex items-center gap-1 truncate text-[11px]", o.nextTaskDue ? due.tone : "text-warn")}>
          <CalendarClock className="size-3 shrink-0" />
          <span className="truncate">{o.nextTaskDue ? `${due.text} — ${o.nextTaskBody}` : "No next step"}</span>
        </p>
      ) : o.closeReason ? (
        <p className="truncate text-[11px] text-subtle">{o.closeReason}</p>
      ) : null}
    </div>
  );
}

function CloseDialog({
  opp,
  stage,
  onClose,
  onDone,
}: {
  opp: Opportunity;
  stage: "won" | "lost";
  onClose: () => void;
  onDone: (reason: string, note: string) => void;
}) {
  const reasons: readonly string[] = stage === "won" ? WIN_REASONS : LOSS_REASONS;
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  return (
    <Modal title={stage === "won" ? `Mark won: ${opp.name}` : `Mark lost: ${opp.name}`} onClose={onClose}>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason) onDone(reason, note);
        }}
      >
        <div>
          <Label htmlFor="crm-reason">{stage === "won" ? "Why did we win?" : "Why did we lose?"}</Label>
          <Select id="crm-reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
            <option value="">Pick a reason…</option>
            {reasons.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="crm-close-note">Note (optional)</Label>
          <Textarea id="crm-close-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} className="min-h-16" />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!reason}>
            Mark {stage}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ list + accounts

function ListView({ board }: { board: CrmBoard }) {
  const [text, setText] = useState("");
  const [stage, setStage] = useState<"" | "open" | Stage>("open");
  const rows = useMemo(() => {
    const t = text.trim().toLowerCase();
    return board.opportunities.filter(
      (o) =>
        (stage === "" || (stage === "open" ? OPEN_STAGES.includes(o.stage) : o.stage === stage)) &&
        (!t || `${o.name} ${o.accountName} ${o.trade} ${o.ownerName} ${o.source}`.toLowerCase().includes(t)),
    );
  }, [board.opportunities, text, stage]);
  const total = rows.reduce((n, o) => n + o.amount, 0);
  const weighted = rows.reduce((n, o) => n + o.weighted, 0);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter by name, account, trade, owner, source" className="h-9 pl-9" />
        </div>
        <Select value={stage} onChange={(e) => setStage(e.target.value as typeof stage)} className="h-9 w-44" aria-label="Stage filter">
          <option value="open">Open stages</option>
          <option value="">All stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </Select>
      </div>
      <p className="text-xs text-muted tabular-nums">
        {rows.length} opportunities · {money0(total)} · weighted {money0(weighted)}
      </p>
      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <table className="w-full table-fixed text-sm">
          <thead className="hidden bg-raised/60 text-left text-xs text-muted md:table-header-group">
            <tr>
              <th className="w-[34%] px-3 py-2 font-medium">Opportunity</th>
              <th className="w-[20%] px-3 py-2 font-medium">Account</th>
              <th className="w-[13%] px-3 py-2 font-medium">Stage</th>
              <th className="w-[12%] px-3 py-2 text-right font-medium">Amount</th>
              <th className="w-[8%] px-3 py-2 text-right font-medium">Chance</th>
              <th className="w-[13%] px-3 py-2 font-medium">Next step</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => {
              const open = OPEN_STAGES.includes(o.stage);
              const due = dueLabel(o.nextTaskDue);
              return (
                <tr
                  key={o.id}
                  className="border-t border-border first:border-t-0 hover:bg-raised/50 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-2 max-md:gap-y-0.5 max-md:px-3 max-md:py-2"
                >
                  <td className="truncate px-3 py-2 max-md:p-0">
                    <Link to="/crm" search={{ opp: o.id }} className="font-medium hover:underline">
                      {o.name}
                    </Link>
                    {o.isDemo ? (
                      <span className="ml-2 align-middle">
                        <DemoTag />
                      </span>
                    ) : o.source === DEMO_LEAD_SOURCE ? (
                      <span className="ml-2 align-middle">
                        <DemoLeadTag />
                      </span>
                    ) : null}
                  </td>
                  <td className="truncate px-3 py-2 text-muted max-md:col-start-1 max-md:p-0 max-md:text-xs">
                    <Link to="/crm" search={{ account: o.accountId }} className="hover:underline">
                      {o.accountName}
                    </Link>
                  </td>
                  <td className="px-3 py-2 max-md:col-start-2 max-md:row-start-2 max-md:p-0">
                    <StageChip stage={o.stage} />
                  </td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums max-md:col-start-2 max-md:row-start-1 max-md:p-0">{money0(o.amount)}</td>
                  <td className="px-3 py-2 text-right text-muted tabular-nums max-md:hidden">{o.effectiveProbability}%</td>
                  <td className={cn("truncate px-3 py-2 text-xs max-md:col-span-2 max-md:p-0", open ? (o.nextTaskDue ? due.tone : "text-warn") : "text-subtle")}>
                    {open ? (o.nextTaskDue ? due.text : "No next step") : o.closeReason || "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="px-3 py-6 text-center text-sm text-muted">No opportunities match.</p> : null}
      </div>
    </div>
  );
}

function AccountsView({ board }: { board: CrmBoard }) {
  const [text, setText] = useState("");
  const t = text.trim().toLowerCase();
  const rows = board.accounts.filter((a) => !t || `${a.name} ${a.industry} ${ACCOUNT_KIND_LABEL[a.kind]}`.toLowerCase().includes(t));
  return (
    <div className="grid gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Filter accounts" className="h-9 pl-9" />
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {rows.map((a) => (
          <Link
            key={a.id}
            to="/crm"
            search={{ account: a.id }}
            className="grid min-w-0 gap-1 rounded-xl border border-border bg-surface p-3 hover:border-border-strong"
            data-testid="crm-account-card"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="truncate font-medium">{a.name}</p>
              {a.isDemo ? <DemoTag /> : null}
              <TestBadge on={a.isTest} />
            </div>
            <p className="truncate text-xs text-muted">
              {ACCOUNT_KIND_LABEL[a.kind]}
              {a.industry ? ` · ${a.industry}` : ""}
            </p>
            <p className="text-xs text-muted tabular-nums">
              {a.openCount} open · {money0(a.openValue)} · won {money0(a.wonValue)} · {a.contactCount} contacts
            </p>
            <p className="text-[11px] text-subtle">{a.lastActivityMs ? `Last touch ${ago(a.lastActivityMs)}` : "No activity yet"}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ follow-ups + dashboard

function FollowUpsView({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: ["crm", "followups"], queryFn: () => getCrmFollowUps() });
  const qc = useQueryClient();
  const reorder = useMutation({
    mutationFn: (ids: string[]) => reorderCrmTasks({ data: { ids } }),
    onMutate: (ids) => {
      const prev = qc.getQueryData<FollowUps>(["crm", "followups"]);
      if (prev) {
        const at = new Map(ids.map((id, i) => [id, i]));
        qc.setQueryData<FollowUps>(["crm", "followups"], { ...prev, tasks: [...prev.tasks].sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0)) });
      }
      return { prev };
    },
    onError: (_e, _i, ctx) => {
      if (ctx?.prev) qc.setQueryData(["crm", "followups"], ctx.prev);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["crm", "followups"] }),
  });
  if (q.isPending) return <p className="text-sm text-muted">Loading…</p>;
  if (q.isError) return <ErrorLine error={q.error} />;
  const { tasks, noNextStep } = q.data;
  const now = Date.now();
  const overdue = tasks.filter((t) => t.dueMs != null && t.dueMs < now).length;
  return (
    <div className="grid gap-4 lg:grid-cols-[3fr_2fr]" data-testid="crm-followups" data-help="crm-followups">
      <Panel>
        <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
          <ClipboardList className="size-4" /> My open tasks
          <span className="text-xs font-normal text-muted">
            {tasks.length}
            {overdue ? <span className="text-danger"> · {overdue} overdue</span> : null}
          </span>
        </h2>
        {tasks.length === 0 ? <p className="py-4 text-sm text-muted">Nothing due. Nice.</p> : null}
        {tasks.length > 1 && canEdit ? <p className="mb-1 text-xs text-muted">Drag the grip to put them in the order you'll work them.</p> : null}
        <SortableList
          items={tasks}
          disabled={!canEdit}
          onReorder={(ids) => reorder.mutate(ids)}
          className="divide-y divide-border"
          testId="crm-task-list"
          render={(t, grip) => <TaskRow t={t} canEdit={canEdit} showContext grip={grip} as="div" />}
        />
        <ErrorLine error={reorder.error} />
      </Panel>
      <Panel>
        <h2 className="mb-1 text-sm font-semibold">My open opportunities with no next step</h2>
        <p className="mb-2 text-xs text-muted">Every open bid should have a next task. Add one so it doesn’t go cold.</p>
        {noNextStep.length === 0 ? <p className="py-2 text-sm text-muted">All covered.</p> : null}
        <ul className="divide-y divide-border">
          {noNextStep.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-2 py-2">
              <Link to="/crm" search={{ opp: o.id }} className="min-w-0">
                <p className="truncate text-sm font-medium hover:underline">{o.name}</p>
                <p className="truncate text-xs text-muted">
                  {o.accountName} · {STAGE_LABEL[o.stage]} · {money0(o.amount)}
                </p>
              </Link>
              <span className="shrink-0 text-[11px] text-subtle">idle {ago(o.updatedMs)}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function TaskRow({ t, canEdit, showContext, grip, as = "li" }: { t: Activity; canEdit: boolean; showContext?: boolean; grip?: ReactNode; as?: "li" | "div" }) {
  const Row = as;
  const qc = useQueryClient();
  const done = useMutation({
    mutationFn: (v: boolean) => setCrmTaskDone({ data: { id: t.id, done: v } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crm"] });
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
    },
  });
  const due = dueLabel(t.dueMs);
  return (
    <Row className="flex items-start gap-3 py-2">
      {grip}
      <input
        type="checkbox"
        className="mt-1 size-4 shrink-0"
        aria-label={`Done: ${t.body}`}
        checked={t.doneMs != null}
        disabled={!canEdit || done.isPending}
        onChange={(e) => done.mutate(e.target.checked)}
      />
      <div className="min-w-0 flex-1">
        <p className={cn("text-sm", t.doneMs && "text-subtle line-through")}>{t.body}</p>
        {showContext ? (
          <p className="truncate text-xs text-muted">
            {t.opportunityId ? (
              <Link to="/crm" search={{ opp: t.opportunityId }} className="hover:underline">
                {t.opportunityName}
              </Link>
            ) : (
              <Link to="/crm" search={{ account: t.accountId }} className="hover:underline">
                {t.accountName}
              </Link>
            )}
            {t.opportunityId ? ` · ${t.accountName}` : ""}
          </p>
        ) : null}
      </div>
      <span className="grid shrink-0 justify-items-end">
        <span className={cn("text-xs", t.doneMs ? "text-subtle" : due.tone)}>{t.doneMs ? "Done" : due.text}</span>
        {t.assignedName && !showContext ? <span className="text-[11px] text-subtle">{t.assignedName}</span> : null}
      </span>
    </Row>
  );
}

function DashboardView() {
  const q = useQuery({ queryKey: ["crm", "dashboard"], queryFn: () => getCrmDashboard() });
  if (q.isPending) return <p className="text-sm text-muted">Loading…</p>;
  if (q.isError) return <ErrorLine error={q.error} />;
  const d = q.data;
  const max = Math.max(1, ...d.stages.map((s) => s.amount));
  const lossMax = Math.max(1, ...d.lossReasons.map((r) => r.count));
  return (
    <div className="grid gap-4" data-testid="crm-dashboard">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Open pipeline" value={money0(d.openValue)} hint={`${d.openCount} open opportunities`} />
        <Stat label="Weighted forecast" value={money0(d.weightedValue)} hint="Amount × chance of award" />
        <Stat label="Win rate" value={d.winRate == null ? "—" : `${d.winRate}%`} hint={`${d.wonCount} won · ${d.lostCount} lost`} />
        <Stat label="Won value" value={money0(d.wonValue)} hint={d.overdueTasks ? `${d.overdueTasks} overdue tasks (team)` : "No overdue tasks"} warn={d.overdueTasks > 0} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <Panel>
          <h2 className="mb-3 text-sm font-semibold">Pipeline by stage</h2>
          <ul className="grid gap-2.5">
            {d.stages.map((s) => (
              <li key={s.stage} className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-3 text-sm sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]">
                <span className="truncate text-muted">{STAGE_LABEL[s.stage]}</span>
                <span className="relative h-5 overflow-hidden rounded bg-raised">
                  <span
                    className={cn("absolute inset-y-0 left-0 rounded", s.stage === "won" ? "bg-ok/60" : s.stage === "lost" ? "bg-subtle/40" : "bg-primary/30")}
                    style={{ width: `${(s.amount / max) * 100}%` }}
                  />
                  {OPEN_STAGES.includes(s.stage) ? (
                    <span className="absolute inset-y-0 left-0 rounded bg-primary/70" style={{ width: `${(s.weighted / max) * 100}%` }} />
                  ) : null}
                </span>
                <span className="text-right text-xs tabular-nums">
                  <b>{shortMoney(s.amount)}</b> <span className="text-muted">({s.count})</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">
            Dark bar = weighted value. Stage chance: Lead 10%, Qualified 25%, Bid 50%, Negotiation 75%, unless set on the opportunity.
          </p>
        </Panel>
        <Panel>
          <h2 className="mb-3 text-sm font-semibold">Why we lose</h2>
          {d.lossReasons.length === 0 ? <p className="text-sm text-muted">No losses recorded yet.</p> : null}
          <ul className="grid gap-2">
            {d.lossReasons.map((r) => (
              <li key={r.reason} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-sm">
                <span className="truncate">{r.reason}</span>
                <span className="text-xs text-muted tabular-nums">{r.count}</span>
                <span className="col-span-2 h-1.5 overflow-hidden rounded bg-raised">
                  <span className="block h-full rounded bg-danger/50" style={{ width: `${(r.count / lossMax) * 100}%` }} />
                </span>
              </li>
            ))}
          </ul>
          {d.winReasons.length ? (
            <>
              <h3 className="mt-4 mb-2 text-sm font-semibold">Why we win</h3>
              <ul className="grid gap-1 text-sm">
                {d.winReasons.map((r) => (
                  <li key={r.reason} className="flex justify-between gap-2">
                    <span className="truncate">{r.reason}</span>
                    <span className="text-xs text-muted tabular-nums">{r.count}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}

function Stat({ label, value, hint, warn }: { label: string; value: string; hint: string; warn?: boolean }) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-surface p-3">
      <p className="truncate text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 truncate font-display text-xl font-semibold tabular-nums sm:text-2xl">{value}</p>
      <p className={cn("mt-0.5 truncate text-xs", warn ? "text-danger" : "text-subtle")}>{hint}</p>
    </div>
  );
}

// ------------------------------------------------------------------ opportunity page

function BackLink({ to }: { to: CrmSearch }) {
  return (
    <Link to="/crm" search={to} className="inline-flex w-fit items-center gap-1 text-sm text-muted hover:text-fg">
      <ArrowLeft className="size-4" /> Back
    </Link>
  );
}

function OpportunityPage({ id, board }: { id: string; board: CrmBoard }) {
  const q = useQuery({ queryKey: ["crm", "opp", id], queryFn: () => getCrmOpportunity({ data: { id } }) });
  const move = useMoveStage();
  const qc = useQueryClient();
  const go = useCrmNav();
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState<"won" | "lost" | null>(null);
  const del = useMutation({
    mutationFn: () => deleteCrmOpportunity({ data: { id } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
      go({});
    },
  });
  if (q.isPending) return <p className="text-sm text-muted">Loading…</p>;
  if (q.isError) return <ErrorLine error={q.error} />;
  const { opportunity: o, contacts, activities } = q.data;
  const canEdit = board.me.canEdit;
  const contact = contacts.find((c) => c.id === o.contactId);
  const awardDate = o.closeDate
    ? new Date(`${o.closeDate}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })
    : "—";

  return (
    <div className="grid min-w-0 gap-4" data-testid="crm-opportunity">
      <BackLink to={{}} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">{o.name}</h2>
            {o.isDemo ? <DemoTag /> : o.source === DEMO_LEAD_SOURCE ? <DemoLeadTag /> : null}
          </div>
          <p className="mt-0.5 text-sm text-muted">
            <Link to="/crm" search={{ account: o.accountId }} className="hover:underline">
              {o.accountName}
            </Link>
            {o.trade ? ` · ${o.trade}` : ""} · owner {o.ownerName || "—"}
          </p>
        </div>
        {canEdit ? (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
            {o.ownerUserId === board.me.userId || board.me.isAdmin ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Delete opportunity"
                onClick={() => {
                  if (window.confirm(`Delete "${o.name}" and its timeline?`)) del.mutate();
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Stage stepper: tap a stage to move it (works on phones, where dragging does not). */}
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" role="group" aria-label="Stage">
        {STAGES.map((s) => (
          <button
            key={s}
            type="button"
            disabled={!canEdit || move.isPending}
            aria-pressed={o.stage === s}
            onClick={() => {
              if (s === o.stage) return;
              if (s === "won" || s === "lost") setClosing(s);
              else move.mutate({ id: o.id, stage: s });
            }}
            className={cn(
              "h-9 shrink-0 rounded-md border px-3 text-sm whitespace-nowrap disabled:cursor-default",
              o.stage === s
                ? s === "won"
                  ? "border-ok bg-ok/15 font-semibold text-ok"
                  : s === "lost"
                    ? "border-border-strong bg-raised font-semibold"
                    : "border-primary bg-primary/10 font-semibold text-primary"
                : "border-border text-muted hover:text-fg",
            )}
          >
            {STAGE_LABEL[s]}
          </button>
        ))}
      </div>
      <ErrorLine error={move.error || del.error} />

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="grid min-w-0 content-start gap-4">
          <Panel>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-3 text-sm">
              <Field label="Amount" value={formatMoney(o.amount)} />
              <Field label="Chance" value={`${o.effectiveProbability}%${o.probability == null && OPEN_STAGES.includes(o.stage) ? " (stage)" : ""}`} />
              <Field label="Weighted" value={formatMoney(o.weighted)} />
              <Field label="Award date" value={awardDate} />
              <Field label="Contact" value={contact ? `${contact.name}${contact.title ? `, ${contact.title}` : ""}` : "—"} />
              <Field label="Source" value={o.source || "—"} />
              {o.closeReason ? (
                <Field label={o.stage === "won" ? "Win reason" : "Loss reason"} value={o.closeReason + (o.closeNote ? ` — ${o.closeNote}` : "")} wide />
              ) : null}
            </dl>
            {contact && (contact.phone || contact.email) ? (
              <div className="mt-3 flex flex-wrap gap-2 text-sm">
                {contact.phone ? (
                  <a href={`tel:${contact.phone}`} className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 hover:border-border-strong">
                    <Phone className="size-3.5" /> {contact.phone}
                  </a>
                ) : null}
                {contact.email ? (
                  <a href={`mailto:${contact.email}`} className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-border px-2 py-1 hover:border-border-strong">
                    {contact.email}
                  </a>
                ) : null}
                {contact.email && o.source === DEMO_LEAD_SOURCE ? (
                  <a
                    href={`mailto:${encodeURIComponent(contact.email).replace(/%40/g, "@")}?subject=${encodeURIComponent("Your CROK demo")}`}
                    className="inline-flex items-center gap-1 rounded-md border border-primary/50 bg-primary/10 px-2 py-1 font-medium text-primary hover:bg-primary/15"
                    data-testid="crm-demo-lead-reply"
                  >
                    <MessageSquare className="size-3.5" /> Reply by email
                  </a>
                ) : null}
              </div>
            ) : null}
          </Panel>
          <JobLinkPanel o={o} canEdit={canEdit} />
        </div>
        <Panel className="min-w-0">
          <h3 className="mb-2 text-sm font-semibold">Activity</h3>
          {canEdit ? <Composer opportunityId={o.id} accountId={o.accountId} contacts={contacts} /> : null}
          <Timeline items={activities} canEdit={canEdit} isAdmin={board.me.isAdmin} />
        </Panel>
      </div>

      {editing ? <OpportunityForm board={board} existing={o} contacts={contacts} onClose={() => setEditing(false)} /> : null}
      {closing ? (
        <CloseDialog
          opp={o}
          stage={closing}
          onClose={() => setClosing(null)}
          onDone={(reason, note) => {
            move.mutate({ id: o.id, stage: closing, reason, note });
            setClosing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function Field({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 break-words">{value}</dd>
    </div>
  );
}

/** Link to a CROK estimate/job, or start a new estimate from this opportunity (won → job). */
function JobLinkPanel({ o, canEdit }: { o: Opportunity; canEdit: boolean }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [bidDue, setBidDue] = useState("");
  const found = useQuery({
    queryKey: ["crm", "job-search", text],
    queryFn: () => searchJobs({ data: { q: text, limit: 8 } }),
    enabled: text.trim().length >= 2,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["crm", "opp", o.id] });
    void qc.invalidateQueries({ queryKey: BOARD_KEY });
  };
  const link = useMutation({ mutationFn: (jobNumber: string) => linkCrmJob({ data: { id: o.id, jobNumber } }), onSuccess: refresh });
  const start = useMutation({
    mutationFn: async () => {
      if (!bidDue) throw new Error(ESTIMATE_CREATE_REQUIRED);
      const job = await createJob({
        data: { name: o.name, client: o.accountName, description: `From CRM opportunity: ${o.name}`, bidDue },
      });
      await linkCrmJob({ data: { id: o.id, jobNumber: job.number } });
      return job.number;
    },
    onSuccess: refresh,
  });
  return (
    <Panel>
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <Handshake className="size-4" /> Estimate / job
      </h3>
      {o.jobNumber ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <Link to="/jobs/$ref" params={{ ref: o.jobNumber }} className="font-medium text-primary hover:underline">
            {o.jobNumber}
          </Link>
          {canEdit ? (
            <Button variant="ghost" size="sm" onClick={() => link.mutate("")}>
              Unlink
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-muted">
          {o.stage === "won" ? "Won — start the estimate/job, or link the one you already have." : "Not linked to a CROK estimate yet."}
        </p>
      )}
      {canEdit && !o.jobNumber ? (
        <div className="mt-2 grid gap-2">
          <div className="grid max-w-xs gap-1">
            <Label htmlFor={`opp-due-${o.id}`}>This Estimate Due Date</Label>
            <Input
              id={`opp-due-${o.id}`}
              type="date"
              required
              value={bidDue}
              onChange={(e) => setBidDue(e.target.value)}
            />
          </div>
          <Button size="sm" variant={o.stage === "won" ? "primary" : "secondary"} disabled={start.isPending || !bidDue} onClick={() => start.mutate()}>
            <Plus className="size-4" /> Start estimate from this opportunity
          </Button>
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="…or find an estimate by number, name or client" className="h-9" />
          {found.data?.length ? (
            <ul className="divide-y divide-border rounded-md border border-border">
              {found.data.map((j) => (
                <li key={j.number}>
                  <button
                    type="button"
                    onClick={() => link.mutate(j.number)}
                    className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-sm hover:bg-raised"
                  >
                    <span className="truncate">
                      <span className="font-mono text-xs">{j.number}</span> {j.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted">{j.status}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : text.trim().length >= 2 && found.isSuccess ? (
            <p className="text-xs text-muted">No estimates match (CROK searches your own estimates).</p>
          ) : null}
          <ErrorLine error={link.error || start.error || found.error} />
        </div>
      ) : null}
    </Panel>
  );
}

// ------------------------------------------------------------------ activity

const KIND_ICON: Record<ActivityKind, typeof StickyNote> = {
  note: StickyNote,
  call: Phone,
  meeting: Users,
  task: ClipboardList,
  stage: Check,
};

function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const COMPOSER_KINDS = [
  { id: "note", label: "Note", icon: StickyNote },
  { id: "call", label: "Call", icon: Phone },
  { id: "meeting", label: "Meeting", icon: Users },
  { id: "task", label: "Task", icon: ClipboardList },
] as const;

function Composer({ opportunityId, accountId, contacts }: { opportunityId?: string; accountId: string; contacts: Contact[] }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<(typeof COMPOSER_KINDS)[number]["id"]>("note");
  const [body, setBody] = useState("");
  const [due, setDue] = useState(tomorrow());
  const [contactId, setContactId] = useState("");
  const [assignee, setAssignee] = useState("");
  const people = useQuery({ queryKey: ["crm", "assignees"], queryFn: () => listCrmAssignees(), enabled: kind === "task", staleTime: 300_000 });
  const add = useMutation({
    mutationFn: () =>
      addCrmActivity({
        data: {
          kind,
          body,
          opportunityId: opportunityId ?? null,
          accountId,
          contactId: contactId || null,
          dueAt: kind === "task" ? new Date(`${due}T09:00:00`).toISOString() : undefined,
          assigneeUserId: kind === "task" && assignee ? assignee : null,
        },
      }),
    onSuccess: () => {
      setBody("");
      void qc.invalidateQueries({ queryKey: ["crm"] });
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (body.trim()) add.mutate();
  }
  const placeholder =
    kind === "task"
      ? "What needs to happen? e.g. Send proposal rev B"
      : kind === "call"
        ? "Who did you talk to and what came of it?"
        : kind === "meeting"
          ? "Meeting notes"
          : "Add a note";
  return (
    <form onSubmit={submit} className="mb-4 grid gap-2 rounded-lg border border-border bg-bg/50 p-2" data-testid="crm-composer">
      <div className="flex flex-wrap gap-1">
        {COMPOSER_KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            onClick={() => setKind(k.id)}
            aria-pressed={kind === k.id}
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs",
              kind === k.id ? "border-primary/50 bg-primary/10 text-fg" : "border-border text-muted hover:text-fg",
            )}
          >
            <k.icon className="size-3.5" /> {k.label}
          </button>
        ))}
      </div>
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} className="min-h-16" placeholder={placeholder} aria-label="Activity text" />
      <div className="flex flex-wrap items-center gap-2">
        {kind === "task" ? (
          <label className="flex items-center gap-1 text-xs text-muted">
            Due <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="h-9 w-40" required />
          </label>
        ) : null}
        {kind === "task" && people.data && people.data.length > 1 ? (
          <Select value={assignee} onChange={(e) => setAssignee(e.target.value)} className="h-9 w-44" aria-label="Assign to">
            <option value="">Assign to me</option>
            {people.data.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </Select>
        ) : null}
        {contacts.length ? (
          <Select value={contactId} onChange={(e) => setContactId(e.target.value)} className="h-9 w-44" aria-label="Contact">
            <option value="">No contact</option>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        ) : null}
        <Button type="submit" size="sm" className="ml-auto" disabled={!body.trim() || add.isPending}>
          {kind === "task" ? "Add task" : `Log ${kind}`}
        </Button>
      </div>
      <ErrorLine error={add.error} />
    </form>
  );
}

function Timeline({ items, canEdit, isAdmin, showOpp }: { items: Activity[]; canEdit: boolean; isAdmin: boolean; showOpp?: boolean }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (id: string) => deleteCrmActivity({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["crm"] }),
  });
  if (items.length === 0) return <p className="py-4 text-center text-sm text-muted">No activity yet.</p>;
  return (
    <ol className="relative ml-2.5 grid gap-3 border-l border-border pl-5" data-testid="crm-timeline">
      {items.map((a) => {
        const Icon = KIND_ICON[a.kind];
        const dot = (
          <span className="absolute top-0.5 -left-[1.95rem] grid size-5 place-items-center rounded-full border border-border bg-surface">
            <Icon className={cn("size-3", a.kind === "stage" ? "text-primary" : "text-muted")} />
          </span>
        );
        if (a.kind === "task") {
          return (
            <li key={a.id} className="relative">
              {dot}
              <ul className="-mt-2">
                <TaskRow t={a} canEdit={canEdit} showContext={showOpp} />
              </ul>
            </li>
          );
        }
        return (
          <li key={a.id} className="relative">
            {dot}
            <div className="flex items-baseline justify-between gap-2">
              <p className="min-w-0 truncate text-xs text-muted">
                <b className="font-medium text-fg">{ACTIVITY_LABEL[a.kind]}</b> · {a.authorName}
                {a.contactName ? ` · with ${a.contactName}` : ""}
                {showOpp && a.opportunityId ? (
                  <>
                    {" · "}
                    <Link to="/crm" search={{ opp: a.opportunityId }} className="hover:underline">
                      {a.opportunityName}
                    </Link>
                  </>
                ) : null}
              </p>
              <span className="flex shrink-0 items-center gap-1 text-[11px] text-subtle">
                {ago(a.createdMs)}
                {canEdit && a.kind !== "stage" && (a.mine || isAdmin) ? (
                  <button type="button" aria-label="Delete" className="rounded p-0.5 hover:text-danger" onClick={() => del.mutate(a.id)}>
                    <X className="size-3" />
                  </button>
                ) : null}
              </span>
            </div>
            <p className={cn("mt-0.5 text-sm break-words whitespace-pre-wrap", a.kind === "stage" && "text-muted")}>{a.body}</p>
          </li>
        );
      })}
    </ol>
  );
}

// ------------------------------------------------------------------ account page

function AccountPage({ id, board, onNewOpp }: { id: string; board: CrmBoard; onNewOpp: (accountId: string) => void }) {
  const q = useQuery({ queryKey: ["crm", "account", id], queryFn: () => getCrmAccount({ data: { id } }) });
  const [editing, setEditing] = useState(false);
  const [contactEdit, setContactEdit] = useState<Contact | "new" | null>(null);
  const qc = useQueryClient();
  const reorderContacts = useMutation({
    mutationFn: (ids: string[]) => reorderCrmContacts({ data: { accountId: id, ids } }),
    onMutate: (ids) => {
      const key = ["crm", "account", id];
      const prev = qc.getQueryData<typeof q.data>(key);
      if (prev) {
        const at = new Map(ids.map((cid, i) => [cid, i]));
        qc.setQueryData(key, { ...prev, contacts: [...prev.contacts].sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0)) });
      }
      return { prev };
    },
    onError: (_e, _i, ctx) => {
      if (ctx?.prev) qc.setQueryData(["crm", "account", id], ctx.prev);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["crm", "account", id] }),
  });
  if (q.isPending) return <p className="text-sm text-muted">Loading…</p>;
  if (q.isError) return <ErrorLine error={q.error} />;
  const { account: a, contacts, opportunities, activities } = q.data;
  const canEdit = board.me.canEdit;
  return (
    <div className="grid min-w-0 gap-4" data-testid="crm-account">
      <BackLink to={{ view: "accounts" }} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">{a.name}</h2>
            {a.isDemo ? <DemoTag /> : null}
            <TestBadge on={a.isTest} />
          </div>
          <p className="mt-0.5 text-sm text-muted">
            {ACCOUNT_KIND_LABEL[a.kind]}
            {a.industry ? ` · ${a.industry}` : ""}
            {a.clientRef ? ` · CROK client ${a.clientRef}` : ""}
          </p>
        </div>
        {canEdit ? (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button size="sm" onClick={() => onNewOpp(a.id)}>
              <Plus className="size-4" /> Opportunity
            </Button>
          </div>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Open" value={money0(a.openValue)} hint={`${a.openCount} opportunities`} />
        <Stat label="Won" value={money0(a.wonValue)} hint="All time" />
        <Stat label="Contacts" value={String(a.contactCount)} hint={a.phone || "No main phone"} />
        <Stat label="Last touch" value={a.lastActivityMs ? ago(a.lastActivityMs) : "—"} hint={a.address || "No address"} />
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="grid min-w-0 content-start gap-4">
          <Panel>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Users className="size-4" /> Contacts
              </h3>
              {canEdit ? (
                <Button variant="ghost" size="sm" onClick={() => setContactEdit("new")}>
                  <Plus className="size-4" /> Add
                </Button>
              ) : null}
            </div>
            {contacts.length === 0 ? <p className="text-sm text-muted">No contacts yet.</p> : null}
<SortableList
              items={contacts}
              disabled={!canEdit}
              onReorder={(ids) => reorderContacts.mutate(ids)}
              className="divide-y divide-border"
              testId="crm-contact-list"
              render={(c, grip) => (
                <div className="flex items-start gap-2 py-2">
                  {grip}
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium">
                      {c.name}
                      {c.role ? <span className="ml-2 rounded border border-border px-1.5 text-[11px] font-normal text-muted">{c.role}</span> : null}
                    </p>
                    <p className="truncate text-xs text-muted">{c.title || "—"}</p>
                    <p className="flex flex-wrap gap-x-3 text-xs">
                      {c.phone ? (
                        <a href={`tel:${c.phone}`} className="text-primary hover:underline">
                          {c.phone}
                        </a>
                      ) : null}
                      {c.mobile ? (
                        <a href={`tel:${c.mobile}`} className="text-primary hover:underline">
                          Mobile {c.mobile}
                        </a>
                      ) : null}
                      {c.email ? (
                        <a href={`mailto:${c.email}`} className="truncate text-primary hover:underline">
                          {c.email}
                        </a>
                      ) : null}
                    </p>
                  </div>
                  {canEdit ? (
                    <Button variant="ghost" size="sm" onClick={() => setContactEdit(c)}>
                      Edit
                    </Button>
                  ) : null}
                </div>
              )}
            />
            <ErrorLine error={reorderContacts.error} />
          </Panel>
          <Panel>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <MessageSquare className="size-4" /> Opportunities
            </h3>
            {opportunities.length === 0 ? <p className="text-sm text-muted">None yet.</p> : null}
            <ul className="divide-y divide-border">
              {opportunities.map((o) => (
                <li key={o.id}>
                  <Link to="/crm" search={{ opp: o.id }} className="flex items-center justify-between gap-2 py-2 hover:bg-raised/40">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{o.name}</span>
                      <span className="block text-xs text-muted tabular-nums">{money0(o.amount)}</span>
                    </span>
                    <StageChip stage={o.stage} />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
          <ClientWorkPanel accountId={a.id} />
          <EmailPanel contacts={contacts} />
          {a.notes ? (
            <Panel>
              <h3 className="mb-1 text-sm font-semibold">Notes</h3>
              <p className="text-sm whitespace-pre-wrap text-muted">{a.notes}</p>
            </Panel>
          ) : null}
        </div>
        <Panel className="min-w-0">
          <h3 className="mb-2 text-sm font-semibold">Activity</h3>
          {canEdit ? <Composer accountId={a.id} contacts={contacts} /> : null}
          <Timeline items={activities} canEdit={canEdit} isAdmin={board.me.isAdmin} showOpp />
        </Panel>
      </div>
      {editing ? <AccountForm existing={a} onClose={() => setEditing(false)} isAdmin={board.me.isAdmin} /> : null}
      {contactEdit ? (
        <ContactForm accountId={a.id} existing={contactEdit === "new" ? undefined : contactEdit} onClose={() => setContactEdit(null)} />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ forms

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const host = usePaneHost();
  const container = host && typeof document !== "undefined" && host !== document.body ? host : undefined;
  if (host == null) return null;
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-2xl border border-border bg-surface p-4 shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-[min(36rem,92vw)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl",
            PHONE_TAPS,
          )}
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <Dialog.Title className="font-display text-lg font-semibold tracking-tight">{title}</Dialog.Title>
            <Dialog.Close className="rounded p-1 text-muted hover:text-fg" aria-label="Close">
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{title}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type FieldSetter<T> = (k: keyof T) => (e: { target: { value: string } }) => void;
function useForm<T extends Record<string, string>>(init: T): [T, FieldSetter<T>, (p: Partial<T>) => void] {
  const [f, setF] = useState(init);
  return [f, (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value })), (patch) => setF((p) => ({ ...p, ...patch }))];
}

function OpportunityForm({
  board,
  accountId,
  existing,
  contacts: knownContacts,
  onClose,
}: {
  board: CrmBoard;
  accountId?: string;
  existing?: Opportunity;
  contacts?: Contact[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const go = useCrmNav();
  const [f, set, patch] = useForm({
    accountId: existing?.accountId ?? accountId ?? board.accounts[0]?.id ?? "",
    contactId: existing?.contactId ?? "",
    name: existing?.name ?? "",
    amount: existing ? moneyInput(existing.amount) : "",
    probability: existing?.probability == null ? "" : String(existing.probability),
    closeDate: existing?.closeDate ?? "",
    trade: existing?.trade ?? "",
    source: existing?.source ?? "",
    stage: existing?.stage ?? "lead",
  });
  const sameAccount = existing && existing.accountId === f.accountId;
  const contactsQ = useQuery({
    queryKey: ["crm", "account", f.accountId],
    queryFn: () => getCrmAccount({ data: { id: f.accountId } }),
    enabled: !!f.accountId && !(sameAccount && knownContacts),
  });
  const contacts = (sameAccount ? knownContacts : undefined) ?? contactsQ.data?.contacts ?? [];
  const save = useMutation({
    mutationFn: () =>
      saveCrmOpportunity({
        data: {
          id: existing?.id,
          accountId: f.accountId,
          contactId: f.contactId || null,
          name: f.name,
          amount: f.amount || 0,
          probability: f.probability === "" ? null : f.probability,
          closeDate: f.closeDate || null,
          trade: f.trade,
          source: f.source,
          stage: existing ? undefined : (f.stage as Stage),
        },
      }),
    onSuccess: (o) => {
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
      void qc.invalidateQueries({ queryKey: ["crm"] });
      onClose();
      if (!existing) go({ opp: o.id });
    },
  });
  const stageDefault = STAGE_PROBABILITY[(existing?.stage ?? f.stage) as Stage];
  return (
    <Modal title={existing ? "Edit opportunity" : "New opportunity"} onClose={onClose}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="sm:col-span-2">
          <Label htmlFor="o-name">Name</Label>
          <Input id="o-name" value={f.name} onChange={set("name")} required maxLength={200} placeholder="e.g. Line 3 PLC migration" autoFocus />
        </div>
        <div>
          <Label htmlFor="o-acct">Account</Label>
          <Select id="o-acct" value={f.accountId} onChange={(e) => patch({ accountId: e.target.value, contactId: "" })} required>
            {board.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="o-contact">Contact</Label>
          <Select id="o-contact" value={f.contactId} onChange={set("contactId")}>
            <option value="">—</option>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="o-amt">Amount ($)</Label>
          <Input id="o-amt" inputMode="decimal" value={f.amount} onChange={set("amount")} placeholder="0" />
        </div>
        <div>
          <Label htmlFor="o-prob">Chance of award (%)</Label>
          <Input id="o-prob" inputMode="numeric" value={f.probability} onChange={set("probability")} placeholder={`${stageDefault} (stage default)`} />
        </div>
        <div>
          <Label htmlFor="o-date">Expected award date</Label>
          <Input id="o-date" type="date" value={f.closeDate} onChange={set("closeDate")} />
        </div>
        <div>
          <Label htmlFor="o-trade">Trade</Label>
          <Select id="o-trade" value={f.trade} onChange={set("trade")}>
            <option value="">—</option>
            {TRADES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="o-src">Source</Label>
          <Input id="o-src" value={f.source} onChange={set("source")} placeholder="Repeat customer, GC invite, plan room…" maxLength={200} />
        </div>
        {!existing ? (
          <div>
            <Label htmlFor="o-stage">Starting stage</Label>
            <Select id="o-stage" value={f.stage} onChange={set("stage")}>
              {OPEN_STAGES.map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABEL[s]}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <div className="sm:col-span-2">
          <ErrorLine error={save.error} />
        </div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending || !f.name.trim() || !f.accountId}>
            {existing ? "Save" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function AccountForm({ existing, onClose, isAdmin }: { existing?: Account; onClose: () => void; isAdmin?: boolean }) {
  const qc = useQueryClient();
  const go = useCrmNav();
  const [f, set] = useForm({
    name: existing?.name ?? "",
    kind: existing?.kind ?? "prospect",
    industry: existing?.industry ?? "",
    phone: existing?.phone ?? "",
    website: existing?.website ?? "",
    address: existing?.address ?? "",
    notes: existing?.notes ?? "",
    clientRef: existing?.clientRef ?? "",
  });
  // The shop's existing client list (crm.crok.us.com/clients) so CRM accounts line up with estimate clients.
  const clientsQ = useQuery({ queryKey: ["clients"], queryFn: () => listClients(), retry: false, staleTime: 60_000 });
  const clients = clientsQ.data ?? [];
  const save = useMutation({
    mutationFn: () => saveCrmAccount({ data: { id: existing?.id, ...f, kind: f.kind as (typeof ACCOUNT_KINDS)[number] } }),
    onSuccess: (a) => {
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
      void qc.invalidateQueries({ queryKey: ["crm"] });
      onClose();
      if (!existing) go({ account: a.id });
    },
  });
  const del = useMutation({
    mutationFn: () => deleteCrmAccount({ data: { id: existing!.id } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: BOARD_KEY });
      onClose();
      go({ view: "accounts" });
    },
  });
  return (
    <Modal title={existing ? "Edit account" : "New account"} onClose={onClose}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="sm:col-span-2">
          <Label htmlFor="a-name">Company name</Label>
          <Input id="a-name" value={f.name} onChange={set("name")} required maxLength={200} autoFocus list="crm-clients" />
          <datalist id="crm-clients">
            {clients.map((c) => (
              <option key={c.id} value={c.company || c.name} />
            ))}
          </datalist>
        </div>
        <div>
          <Label htmlFor="a-kind">Type</Label>
          <Select id="a-kind" value={f.kind} onChange={set("kind")}>
            {ACCOUNT_KINDS.map((k) => (
              <option key={k} value={k}>
                {ACCOUNT_KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="a-ind">Industry</Label>
          <Input id="a-ind" value={f.industry} onChange={set("industry")} maxLength={200} placeholder="Food & beverage, water, data center…" />
        </div>
        <div>
          <Label htmlFor="a-phone">Main phone</Label>
          <Input id="a-phone" value={f.phone} onChange={set("phone")} maxLength={60} inputMode="tel" />
        </div>
        <div>
          <Label htmlFor="a-web">Website</Label>
          <Input id="a-web" value={f.website} onChange={set("website")} maxLength={200} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="a-addr">Address</Label>
          <Input id="a-addr" value={f.address} onChange={set("address")} maxLength={2000} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="a-client">CROK client link (optional)</Label>
          <Select id="a-client" value={f.clientRef} onChange={set("clientRef")}>
            <option value="">{clientsQ.isError ? "Client list unavailable right now" : "Not linked"}</option>
            {f.clientRef && !clients.some((c) => c.number === f.clientRef) ? <option value={f.clientRef}>{f.clientRef}</option> : null}
            {clients.map((c) => (
              <option key={c.id} value={c.number}>
                {c.number} — {c.company || c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="a-notes">Notes</Label>
          <Textarea id="a-notes" value={f.notes} onChange={set("notes")} maxLength={2000} className="min-h-16" />
        </div>
        <div className="sm:col-span-2">
          <ErrorLine error={save.error || del.error} />
        </div>
        <div className="flex items-center justify-between gap-2 sm:col-span-2">
          {existing && isAdmin ? (
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={() => {
                if (window.confirm(`Delete ${existing.name} with all its contacts, opportunities and activity?`)) del.mutate();
              }}
            >
              Delete account
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !f.name.trim()}>
              {existing ? "Save" : "Create"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function ContactForm({ accountId, existing, onClose }: { accountId: string; existing?: Contact; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, set] = useForm({
    name: existing?.name ?? "",
    title: existing?.title ?? "",
    role: existing?.role ?? "",
    email: existing?.email ?? "",
    phone: existing?.phone ?? "",
    mobile: existing?.mobile ?? "",
    notes: existing?.notes ?? "",
  });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["crm"] });
    void qc.invalidateQueries({ queryKey: BOARD_KEY });
    onClose();
  };
  const save = useMutation({ mutationFn: () => saveCrmContact({ data: { id: existing?.id, accountId, ...f } }), onSuccess: done });
  const del = useMutation({ mutationFn: () => deleteCrmContact({ data: { id: existing!.id } }), onSuccess: done });
  return (
    <Modal title={existing ? "Edit contact" : "New contact"} onClose={onClose}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div>
          <Label htmlFor="c-name">Name</Label>
          <Input id="c-name" value={f.name} onChange={set("name")} required maxLength={200} autoFocus />
        </div>
        <div>
          <Label htmlFor="c-title">Title</Label>
          <Input id="c-title" value={f.title} onChange={set("title")} maxLength={200} />
        </div>
        <div>
          <Label htmlFor="c-email">Email</Label>
          <Input id="c-email" type="email" value={f.email} onChange={set("email")} maxLength={200} />
        </div>
        <div>
          <Label htmlFor="c-phone">Phone</Label>
          <Input id="c-phone" value={f.phone} onChange={set("phone")} maxLength={60} inputMode="tel" />
        </div>
        <div>
          <Label htmlFor="c-mobile">Mobile</Label>
          <Input id="c-mobile" value={f.mobile} onChange={set("mobile")} maxLength={60} inputMode="tel" />
        </div>
        <div>
          <Label htmlFor="c-role">Role</Label>
          <Input id="c-role" value={f.role} onChange={set("role")} maxLength={60} list="crm-roles" placeholder="e.g. Decision maker" />
          <datalist id="crm-roles">
            {CONTACT_ROLES.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="c-notes">Notes</Label>
          <Textarea id="c-notes" value={f.notes} onChange={set("notes")} maxLength={2000} className="min-h-16" />
        </div>
        <div className="sm:col-span-2">
          <ErrorLine error={save.error || del.error} />
        </div>
        <div className="flex items-center justify-between gap-2 sm:col-span-2">
          {existing ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                if (window.confirm(`Remove ${existing.name}?`)) del.mutate();
              }}
            >
              <Trash2 className="size-4" /> Remove
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending || !f.name.trim()}>
              Save
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

const CONTACT_ROLES = ["Decision maker", "Project manager", "Purchasing", "Engineer", "Site contact", "Accounts payable", "Estimator"];

const workTone = (status: string) => (status === "estimate" ? "text-muted" : status === "active" ? "text-ok" : "text-subtle");

/** The client page's estimates, jobs and change orders, from the Estimate data the caller may see. */
function ClientWorkPanel({ accountId }: { accountId: string }) {
  const q = useQuery({ queryKey: ["crm", "work", accountId], queryFn: () => getCrmClientWork({ data: { id: accountId } }) });
  return (
    <Panel>
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold" data-help="crm-client-work">
        <ClipboardList className="size-4" /> Estimates, jobs and change orders
      </h3>
      <p className="mb-2 text-xs text-muted">Matched by the estimate's Client name, plus any proposal tied to an opportunity here.</p>
      {q.isPending ? <p className="text-sm text-muted">Loading…</p> : null}
      <ErrorLine error={q.error} />
      {q.data ? (
        <div className="grid gap-3 text-sm" data-testid="crm-client-work">
          {(
            [
              ["Estimates", q.data.estimates],
              ["Jobs", q.data.jobs],
            ] as const
          ).map(([label, rows]) => (
            <div key={label}>
              <p className="text-xs font-semibold uppercase tracking-wide text-subtle">
                {label} <span className="font-normal">{rows.length}</span>
              </p>
              {rows.length === 0 ? <p className="text-xs text-muted">None.</p> : null}
              <ul className="divide-y divide-border">
                {rows.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                    <Link to="/jobs/$ref" params={{ ref: p.number }} className="min-w-0 truncate hover:underline">
                      <span className="tabular-nums text-muted">{p.number}</span> {p.name}
                    </Link>
                    <span className={cn("shrink-0 text-xs capitalize", workTone(p.status))}>{p.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-subtle">
              Change orders <span className="font-normal">{q.data.changeOrders.length}</span>
            </p>
            {q.data.changeOrders.length === 0 ? <p className="text-xs text-muted">None.</p> : null}
            <ul className="divide-y divide-border">
              {q.data.changeOrders.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0 truncate">
                    <span className="tabular-nums text-muted">
                      {c.projectNumber}
                      {c.number ? ` ${c.number}` : ""}
                    </span>{" "}
                    {c.title}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums">
                    {money0(c.amount)} <span className="capitalize text-subtle">{c.status}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </Panel>
  );
}

/** Placeholder until CROK mail lands (see src/lib/crm-mail.ts). Sends and reads nothing. */
function EmailPanel({ contacts }: { contacts: Contact[] }) {
  const addresses = contacts.map((c) => c.email).filter(Boolean);
  return (
    <Panel>
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold" data-help="crm-email">
        <MessageSquare className="size-4" /> Email
      </h3>
      {CRM_MAIL_READY ? null : (
        <p className="text-xs text-muted" data-testid="crm-email-placeholder">
          Coming with CROK mail: sending from here and this client's email history
          {addresses.length ? ` (${addresses.length} contact address${addresses.length === 1 ? "" : "es"} on file)` : ""}. Until then, tap an email address to use your
          own mail app, then log it as a note.
        </p>
      )}
    </Panel>
  );
}
