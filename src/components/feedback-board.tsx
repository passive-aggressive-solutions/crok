import * as Dialog from "@radix-ui/react-dialog";
import { LookArt } from "@/components/look-art";
import { usePaneHost } from "@/components/ui/pane-frame";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bug, ExternalLink, Lightbulb, Pencil, Search, ThumbsUp, Trash2, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { FeedbackAttach, FeedbackFileList } from "@/components/feedback-files";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  BODY_MAX,
  FEEDBACK_STATUSES,
  KIND_LABEL,
  NOTE_MAX,
  STATUS_LABEL,
  feedbackTitle,
  summarize,
  topOpen,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackStatus,
} from "@/lib/feedback-core";
import {
  addFeedbackFiles,
  deleteFeedback,
  editFeedback,
  getFeedbackBoard,
  removeFeedbackFile,
  setFeedbackStatus,
  voteFeedback,
  type FeedbackBoard as Board,
} from "@/lib/feedback";
import { PHONE_TAPS } from "@/lib/tap";

/**
 * Feedback board: every bug and idea in the shop, with +1 votes. Shown
 * in the Me page's "Open board" drawer and full-page at /feedback. All text is
 * rendered as plain React text (never HTML).
 */

export const FEEDBACK_QUERY_KEY = ["feedback-board"] as const;

export function useFeedbackBoard() {
  return useQuery({ queryKey: FEEDBACK_QUERY_KEY, queryFn: () => getFeedbackBoard(), staleTime: 15_000 });
}

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

const STATUS_CHIP: Record<FeedbackStatus, string> = {
  new: "border-border text-muted",
  planned: "border-primary/40 text-primary",
  in_progress: "border-warn/50 text-warn",
  done: "border-ok/50 text-ok",
  wont_do: "border-border text-subtle",
  duplicate: "border-border text-subtle",
};

export function StatusChip({ status }: { status: FeedbackStatus }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center rounded-full border px-2 text-[11px] font-medium",
        STATUS_CHIP[status],
      )}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

export function KindIcon({ kind, className }: { kind: FeedbackKind; className?: string }) {
  const Icon = kind === "bug" ? Bug : Lightbulb;
  return <Icon className={cn("size-4 shrink-0", kind === "bug" ? "text-danger" : "text-warn", className)} aria-label={KIND_LABEL[kind]} />;
}

type Tab = "bugs" | "ideas" | "new" | "done" | "all";
const TABS: { id: Tab; label: string }[] = [
  { id: "bugs", label: "Top bugs" },
  { id: "ideas", label: "Top ideas" },
  { id: "new", label: "New" },
  { id: "done", label: "Done" },
  { id: "all", label: "All" },
];

function tabItems(items: FeedbackItem[], tab: Tab): FeedbackItem[] {
  if (tab === "bugs") return topOpen(items, "bug");
  if (tab === "ideas") return topOpen(items, "feature");
  if (tab === "new") return items.filter((i) => i.status === "new").sort((a, b) => b.createdMs - a.createdMs);
  if (tab === "done") return items.filter((i) => i.status === "done").sort((a, b) => b.updatedMs - a.updatedMs);
  return [...items].sort((a, b) => b.createdMs - a.createdMs);
}

/** Keeps the cached board in step after a change to one item. */
function useBoardMutation<TVars>(fn: (vars: TVars) => Promise<FeedbackItem | { id: string }>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (res) => {
      qc.setQueryData<Board>(FEEDBACK_QUERY_KEY, (cur) => {
        if (!cur) return cur;
        if (!("kind" in res)) return { ...cur, items: cur.items.filter((i) => i.id !== res.id) };
        return { ...cur, items: cur.items.map((i) => (i.id === res.id ? res : i)) };
      });
      // Merges and votes touch other items' counts too.
      void qc.invalidateQueries({ queryKey: FEEDBACK_QUERY_KEY });
    },
  });
}

export function FeedbackBoard({ className }: { className?: string }) {
  const q = useFeedbackBoard();
  const [tab, setTab] = useState<Tab>("ideas");
  const [search, setSearch] = useState("");
  const items = useMemo(() => q.data?.items ?? [], [q.data]);
  const summary = useMemo(() => summarize(items), [items]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = tabItems(items, tab);
    return needle ? list.filter((i) => i.body.toLowerCase().includes(needle) || i.authorName.toLowerCase().includes(needle)) : list;
  }, [items, tab, search]);

  if (q.isPending) return <p className="text-sm text-muted">Loading the board…</p>;
  if (q.isError) {
    return (
      <p className="text-sm text-danger">
        Could not load the board.{" "}
        <button type="button" className="underline" onClick={() => void q.refetch()}>
          Try again
        </button>
      </p>
    );
  }
  const isAdmin = q.data.isAdmin;
  const targets = items.filter((i) => i.status !== "duplicate");

  return (
    <div className={cn("grid min-w-0 content-start gap-4", PHONE_TAPS, className)} data-testid="feedback-board">
      <section aria-label="Summary" className="grid gap-3 rounded-xl border border-border bg-surface p-3">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted" data-testid="feedback-counts">
          {FEEDBACK_STATUSES.map((s) => (
            <span key={s}>
              {STATUS_LABEL[s]} <span className="font-medium tabular-nums text-fg">{summary.counts[s]}</span>
            </span>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <TopList title="Top ideas" items={summary.topIdeas} empty="No open ideas yet." />
          <TopList title="Top bugs" items={summary.topBugs} empty="No open bugs. Nice." />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Board view" className="flex flex-wrap gap-1" data-help="feedback-tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                "h-8 rounded-full border px-3 text-sm",
                tab === t.id ? "border-primary/40 bg-raised text-fg" : "border-border text-muted hover:text-fg",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        <label className="relative ml-auto min-w-40 flex-1 sm:max-w-60">
          <span className="sr-only">Search feedback</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" className="h-9 pl-8" />
        </label>
      </div>

      {shown.length ? (
        <ul className="grid gap-2" data-testid="feedback-list">
          {shown.map((item) => (
            <li key={item.id}>
              <ItemCard item={item} isAdmin={isAdmin} targets={targets} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-border bg-surface px-4 py-6 text-center text-sm text-muted">
          <LookArt kind={search.trim() ? "search" : "items"} />
          {search.trim() ? "Nothing matches." : "Nothing here yet."}
        </p>
      )}
    </div>
  );
}

function TopList({ title, items, empty }: { title: string; items: FeedbackItem[]; empty: string }) {
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
      {items.length ? (
        <ol className="mt-1 grid gap-0.5 text-sm">
          {items.map((i) => (
            <li key={i.id} className="flex min-w-0 items-baseline gap-2">
              <span className="w-6 shrink-0 text-right text-xs font-medium tabular-nums text-muted">{i.votes}</span>
              <span className="min-w-0 truncate" title={i.body}>
                {feedbackTitle(i.body)}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-1 text-sm text-subtle">{empty}</p>
      )}
    </div>
  );
}

export function VoteButton({ item }: { item: FeedbackItem }) {
  const vote = useBoardMutation((on: boolean) => voteFeedback({ data: { id: item.id, on } }));
  const disabled = item.status === "duplicate" || vote.isPending;
  return (
    <button
      type="button"
      aria-pressed={item.myVote}
      aria-label={`${item.myVote ? "Remove your +1" : "+1"} (${item.votes} vote${item.votes === 1 ? "" : "s"})`}
      disabled={disabled}
      onClick={() => vote.mutate(!item.myVote)}
      className={cn(
        "flex h-9 w-14 shrink-0 items-center justify-center gap-1.5 rounded-md border px-2 text-sm font-medium tabular-nums disabled:opacity-50",
        item.myVote ? "border-primary/50 bg-primary/10 text-fg" : "border-border text-muted hover:text-fg",
      )}
    >
      <ThumbsUp className={cn("size-4", item.myVote && "fill-current")} aria-hidden />
      {item.votes}
    </button>
  );
}

function ItemCard({ item, isAdmin, targets }: { item: FeedbackItem; isAdmin: boolean; targets: FeedbackItem[] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.body);
  const [error, setError] = useState("");
  const edit = useBoardMutation((body: string) => editFeedback({ data: { id: item.id, body } }));
  const del = useBoardMutation(() => deleteFeedback({ data: { id: item.id } }));
  const add = useBoardMutation((files: { filename: string; base64: string }[]) =>
    addFeedbackFiles({ data: { id: item.id, files } }),
  );
  const removeFile = useBoardMutation((fileId: string) => removeFeedbackFile({ data: { id: item.id, fileId } }));
  const target = item.duplicateOf ? targets.find((t) => t.id === item.duplicateOf) : null;
  const files = item.files ?? [];
  const usedBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const onRemove = item.canDelete
    ? (fileId: string) => {
        setError("");
        removeFile.mutate(fileId, { onError: (err) => setError(err.message) });
      }
    : undefined;

  return (
    <article className="rounded-xl border border-border bg-surface p-3" data-testid="feedback-item">
      <div className="flex items-start gap-3">
        <VoteButton item={item} />
        <div className="min-w-0 flex-1">
          {editing ? (
            <form
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setError("");
                edit.mutate(draft, { onSuccess: () => setEditing(false), onError: (err) => setError(err.message) });
              }}
            >
              <FeedbackAttach
                count={files.length}
                usedBytes={usedBytes}
                enabled={item.canEdit}
                busy={add.isPending}
                onAdded={(picked) => {
                  setError("");
                  add.mutate(
                    picked.map((file) => ({ filename: file.filename, base64: file.base64 })),
                    { onError: (err) => setError(err.message) },
                  );
                }}
              >
                <Textarea
                  value={draft}
                  maxLength={BODY_MAX}
                  onChange={(e) => setDraft(e.target.value)}
                  className="min-h-20 text-sm"
                  aria-label="Edit your note"
                />
                <FeedbackFileList files={files} onRemove={onRemove} />
              </FeedbackAttach>
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={edit.isPending || !draft.trim()}>
                  Save
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => (setEditing(false), setDraft(item.body))}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <FeedbackAttach
              count={files.length}
              usedBytes={usedBytes}
              enabled={item.canEdit}
              busy={add.isPending}
              onAdded={(picked) => {
                setError("");
                add.mutate(
                  picked.map((file) => ({ filename: file.filename, base64: file.base64 })),
                  { onError: (err) => setError(err.message) },
                );
              }}
            >
              <p className="whitespace-pre-wrap break-words text-sm text-fg">{item.body}</p>
              <FeedbackFileList files={files} onRemove={onRemove} />
            </FeedbackAttach>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <KindIcon kind={item.kind} className="size-3.5" />
            <span>{KIND_LABEL[item.kind]}</span>
            <span aria-hidden>·</span>
            <span>{item.authorName}</span>
            <span aria-hidden>·</span>
            <time dateTime={new Date(item.createdMs).toISOString()}>{ago(item.createdMs)}</time>
            <StatusChip status={item.status} />
            {item.status === "duplicate" ? (
              <span className="min-w-0 truncate">of “{target ? feedbackTitle(target.body, 50) : "another item"}”</span>
            ) : null}
            {item.canEdit && !editing ? (
              <button type="button" className="inline-flex items-center gap-1 hover:text-fg" onClick={() => setEditing(true)}>
                <Pencil className="size-3.5" aria-hidden /> Edit
              </button>
            ) : null}
            {item.canDelete ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 hover:text-danger"
                disabled={del.isPending}
                onClick={() => {
                  if (window.confirm("Delete this note?")) del.mutate(undefined, { onError: (err) => setError(err.message) });
                }}
              >
                <Trash2 className="size-3.5" aria-hidden /> Delete
              </button>
            ) : null}
          </div>
          {item.adminNote ? (
            <p className="mt-2 whitespace-pre-wrap break-words rounded-md bg-raised px-2.5 py-1.5 text-xs text-fg">
              <span className="font-medium text-muted">Admin: </span>
              {item.adminNote}
            </p>
          ) : null}
          {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
          {isAdmin ? <AdminControls item={item} targets={targets} /> : null}
        </div>
      </div>
    </article>
  );
}

function AdminControls({ item, targets }: { item: FeedbackItem; targets: FeedbackItem[] }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<FeedbackStatus>(item.status);
  const [note, setNote] = useState(item.adminNote);
  const [dupOf, setDupOf] = useState(item.duplicateOf ?? "");
  const [error, setError] = useState("");
  const save = useBoardMutation((vars: { status: FeedbackStatus; adminNote: string; duplicateOf?: string }) =>
    setFeedbackStatus({ data: { id: item.id, ...vars } }),
  );
  const choices = targets.filter((t) => t.id !== item.id && t.status !== "duplicate");
  if (!open) {
    return (
      <button type="button" className="mt-2 text-xs text-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => setOpen(true)}>
        Manage
      </button>
    );
  }
  return (
    <form
      className="mt-2 grid gap-2 rounded-md border border-border p-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError("");
        if (status === "duplicate" && !dupOf) return setError("Pick the original item.");
        save.mutate(
          { status, adminNote: note, duplicateOf: status === "duplicate" ? dupOf : undefined },
          { onSuccess: () => setOpen(false), onError: (err) => setError(err.message) },
        );
      }}
    >
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Status" className="h-9 w-40 text-sm" value={status} onChange={(e) => setStatus(e.target.value as FeedbackStatus)}>
          {FEEDBACK_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </Select>
        {status === "duplicate" ? (
          <Select aria-label="Duplicate of" className="h-9 min-w-0 flex-1 text-sm" value={dupOf} onChange={(e) => setDupOf(e.target.value)}>
            <option value="">Duplicate of…</option>
            {choices.map((t) => (
              <option key={t.id} value={t.id}>
                {KIND_LABEL[t.kind]}: {feedbackTitle(t.body, 60)} ({t.votes})
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      <Textarea
        aria-label="Admin note"
        placeholder="Note everyone can see (optional)"
        value={note}
        maxLength={NOTE_MAX}
        onChange={(e) => setNote(e.target.value)}
        className="min-h-16 text-sm"
      />
      {status === "duplicate" ? <p className="text-xs text-muted">Votes move to the original item.</p> : null}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** "Pop out for a quick look": right-side drawer on desktop, full-screen sheet on phones. */
export function FeedbackDrawer({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
}) {
  const host = usePaneHost();
  const container = host && host !== document.body ? host : undefined;
  if (host == null) return null;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          className="fixed inset-0 z-50 flex flex-col bg-bg shadow-2xl outline-none sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[36rem] sm:max-w-[92vw] sm:border-l sm:border-border"
          data-testid="feedback-drawer"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
            <Dialog.Title className="text-lg font-semibold tracking-tight">Feedback board</Dialog.Title>
            <Dialog.Description className="sr-only">
              Bugs and ideas from everyone in the shop. Vote with +1.
            </Dialog.Description>
            <Link
              to="/feedback"
              className="ml-auto inline-flex items-center gap-1 text-sm text-muted hover:text-fg max-sm:min-h-10"
              onClick={() => onOpenChange(false)}
            >
              Full page <ExternalLink className="size-3.5" aria-hidden />
            </Link>
            <Dialog.Close
              className="flex size-9 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-fg max-sm:size-10"
              aria-label="Close"
            >
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children ?? <FeedbackBoard />}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
