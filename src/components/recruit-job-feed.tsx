import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { DeviceStamp } from "@/components/device-stamp";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { useAutoSave } from "@/components/save/use-auto-save";
import { SaveStatus } from "@/components/save/save-status";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { FEED_SOURCES, type FeedSource } from "@/lib/job-feed-core";
import {
  getJobFeedAdmin,
  getJobFeedBoardJobs,
  importJobFeedCsv,
  importJobFeedSeed,
  queueJobFeed,
  saveJobFeedBoard,
  saveJobFeedPriority,
  setJobFeedBoardEnabled,
  type FeedBoardRow,
} from "@/lib/job-feed";
import { US_STATES, stateName } from "@/lib/recruit-core";

const KEY = ["recruit-job-feed"];
const SOURCE_LABEL: Record<FeedSource, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  usajobs: "USAJOBS",
  jsonld: "Careers page (JSON-LD)",
  schema_org: "schema.org (later)",
  nlx: "NLx (later)",
};

const empty = { source: "greenhouse" as FeedSource, token: "", employer: "", enabled: true };

/** Recruit → Job feed. One tab on screen. Owner and Admin only. */
export function RecruitJobFeed() {
  const q = useQuery({ queryKey: KEY, queryFn: () => getJobFeedAdmin(), retry: false });
  const [tab, setTab] = useState<"boards" | "coverage" | "add" | "import">("boards");
  if (q.isLoading) return <p className="text-sm text-muted">Loading job feed…</p>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  const view = q.data!;
  if (!view.ready) return <p className="text-sm text-muted">The job feed turns on when this change reaches production.</p>;
  return (
    <section className="grid min-h-0 gap-3" data-testid="recruit-job-feed">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={tab === "boards" ? "primary" : "secondary"} onClick={() => setTab("boards")}>Boards</Button>
        <Button size="sm" variant={tab === "coverage" ? "primary" : "secondary"} onClick={() => setTab("coverage")}>Coverage</Button>
        <Button size="sm" variant={tab === "add" ? "primary" : "secondary"} onClick={() => setTab("add")}>Add board</Button>
        <Button size="sm" variant={tab === "import" ? "primary" : "secondary"} onClick={() => setTab("import")}>Import</Button>
      </div>
      {tab === "add" ? <AddBoard /> : tab === "import" ? <ImportBoards /> : tab === "coverage" ? <Coverage priority={view.priorityStates} counts={view.stateCounts} /> : <BoardList boards={view.boards} />}
    </section>
  );
}

function BoardList({ boards }: { boards: FeedBoardRow[] }) {
  const qc = useQueryClient();
  const [openId, setOpenId] = useState<number | null>(null);
  const open = boards.find((board) => board.id === openId) ?? null;
  const fetchNow = useMutation({
    mutationFn: () => queueJobFeed(),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  if (open) return <BoardJobs key={open.id} board={open} onBack={() => setOpenId(null)} />;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted">Source boards ({boards.length})</h2>
        <Button size="sm" variant="secondary" onClick={() => fetchNow.mutate()} disabled={fetchNow.isPending}>Fetch now</Button>
      </div>
      {fetchNow.isError ? <p className="text-sm text-danger">{(fetchNow.error as Error).message}</p> : null}
      {fetchNow.isSuccess ? <p className="text-xs text-muted">Queued. Counts show up here after the worker finishes.</p> : null}
      <div className="max-h-[calc(100vh-16rem)] overflow-auto rounded-xl border border-border">
        {boards.length === 0 ? <p className="p-3 text-sm text-muted">No boards yet. Add one, or import the reviewed starter list.</p> : null}
        <ul className="divide-y divide-border">
          {boards.map((board) => <BoardRow key={board.id} board={board} onOpen={setOpenId} />)}
        </ul>
      </div>
    </div>
  );
}

function BoardRow({ board, onOpen }: { board: FeedBoardRow; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(board.enabled);
  const save = useAutoSave({
    value: enabled,
    saved: board.enabled,
    mode: "instant",
    onSave: async (next) => {
      await setJobFeedBoardEnabled({ data: { id: board.id, enabled: next } });
      await qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const status = board.lastStatus === "ok" ? "Fetched" : board.lastStatus === "error" ? "Error" : board.lastStatus === "skipped" ? "Skipped" : "Not fetched yet";
  return (
    <li className="grid cursor-pointer gap-1 px-3 py-2 hover:bg-raised" onClick={() => onOpen(board.id)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-fg">{board.employer}</p>
          <p className="truncate text-xs text-muted">{SOURCE_LABEL[board.source as FeedSource] ?? board.source}{board.token ? ` · ${board.token}` : ""}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(board.id);
            }}
          >
            View jobs ({board.activeCount})
          </Button>
          <label className="flex items-center gap-2 text-sm text-fg" onClick={(e) => e.stopPropagation()}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} aria-label={`Enable ${board.employer}`} />
            On
          </label>
        </div>
      </div>
      <p className="text-xs text-muted">
        {status}
        {board.lastReason ? ` · ${board.lastReason}` : board.lastError ? ` · ${board.lastError}` : ""}
        {board.lastStatus ? ` · ${board.lastFetched} fetched, ${board.lastUpserted} saved, ${board.lastTooOld} too old, ${board.lastExpiredMissing} left source, ${board.lastExpiredAge} past max age, ${board.lastDurationMs} ms` : ""}
        {" · "}
        <DeviceStamp iso={board.lastFetchAt} />
      </p>
      <div onClick={(e) => e.stopPropagation()}>
        <SaveStatus status={save.status} onRetry={save.retry} />
      </div>
    </li>
  );
}

function jobPlace(city: string, state: string): string {
  return [city, state].filter(Boolean).join(", ") || "—";
}

function BoardJobs({ board, onBack }: { board: FeedBoardRow; onBack: () => void }) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState({ q: "", page: 1 });
  useEffect(() => {
    const next = draft.trim();
    const timer = window.setTimeout(() => {
      setQuery((prev) => (prev.q === next ? prev : { q: next, page: 1 }));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [draft]);
  const jobs = useQuery({
    queryKey: [...KEY, "board", board.id, query.q, query.page],
    queryFn: () => getJobFeedBoardJobs({ data: { boardId: board.id, q: query.q, page: query.page } }),
    retry: false,
  });
  const view = jobs.data;
  const count = view?.activeCount ?? board.activeCount;
  const pageCount = view ? Math.max(1, Math.ceil(view.total / view.pageSize)) : 1;
  const q = query.q;
  const page = query.page;
  return (
    <div className="flex max-h-[calc(100vh-16rem)] min-h-0 flex-col gap-2" data-testid="board-jobs">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-medium text-fg">{board.employer}</h2>
          <p className="text-xs text-muted">
            {count} saved {count === 1 ? "job" : "jobs"}
            {q && view ? ` · ${view.total} ${view.total === 1 ? "match" : "matches"}` : ""}
          </p>
        </div>
        <Button type="button" size="sm" variant="secondary" onClick={onBack}>Back to boards</Button>
      </div>
      <div className="shrink-0">
        <Label htmlFor="board-job-filter">Filter</Label>
        <Input
          id="board-job-filter"
          value={draft}
          maxLength={80}
          placeholder="Title, employer, city, or state"
          onChange={(e) => setDraft(e.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border">
        {jobs.isLoading ? <p className="p-3 text-sm text-muted">Loading saved jobs…</p> : null}
        {jobs.isError ? <p className="p-3 text-sm text-danger">{(jobs.error as Error).message}</p> : null}
        {view && view.rows.length === 0 ? (
          <p className="p-3 text-sm text-muted">{q ? "No saved jobs match that filter." : "This board has no saved jobs."}</p>
        ) : null}
        <ul className="divide-y divide-border">
          {view?.rows.map((row) => (
            <li key={row.id} className="grid gap-1 px-3 py-2">
              <p className="text-sm font-medium text-fg">{row.title}</p>
              <p className="text-sm text-fg">{row.employer}</p>
              <p className="text-xs text-muted">{jobPlace(row.city, row.state)}</p>
              <p className="text-xs text-muted">Posted <DeviceStamp iso={row.postedAt} /></p>
              {row.applyUrl ? (
                <a className="text-sm text-fg underline" href={row.applyUrl} target="_blank" rel="noopener noreferrer">Original posting</a>
              ) : (
                <span className="text-sm text-muted">No posting link</span>
              )}
            </li>
          ))}
        </ul>
      </div>
      {view && view.total > view.pageSize ? (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={page <= 1} onClick={() => setQuery((current) => ({ ...current, page: Math.max(1, current.page - 1) }))}>Previous</Button>
          <p className="text-xs text-muted">Page {page} of {pageCount}</p>
          <Button type="button" size="sm" variant="secondary" disabled={page >= pageCount} onClick={() => setQuery((current) => ({ ...current, page: current.page + 1 }))}>Next</Button>
        </div>
      ) : null}
    </div>
  );
}

function Coverage({ priority, counts }: { priority: string[]; counts: { state: string; n: number }[] }) {
  const qc = useQueryClient();
  const savedKey = priority.join(",");
  const [draft, setDraft] = useState(priority);
  const draftKey = draft.join(",");
  const { dirty } = useDirtyForm({ value: draftKey, baseline: savedKey });
  const byState = new Map(counts.map((row) => [row.state, row.n]));
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const homeLine = priority.map((code) => `${stateName(code) || code} ${byState.get(code) ?? 0}`).join(" · ");
  const problem = draft.length === 0 ? "Pick at least one state." : null;
  const save = useMutation({
    mutationFn: () => saveJobFeedPriority({ data: { states: draft } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <form
      className="grid h-[min(42rem,calc(100dvh-16rem))] min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-3"
      data-testid="job-feed-coverage"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !problem) save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        className="shrink-0"
        dirty={dirty}
        pending={save.isPending}
        valid={!problem}
        error={save.isError ? (save.error as Error).message : problem}
        onSave={() => save.mutate()}
        onDiscard={() => setDraft(priority)}
        saveLabel="Save priority states"
      />
      <div className="shrink-0">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted">Listings by state</h2>
        <p className="text-sm text-fg">{total} live listing{total === 1 ? "" : "s"}. {homeLine || "No priority states yet."}</p>
        <p className="text-xs text-muted">
          Every state stays on the public board. Priority states sort first when no state filter is set.
          Default is Kentucky and Tennessee. All 50 states and DC can be priority. Home states on the public Jobs page uses this list.
        </p>
      </div>
      <ul className="grid h-full min-h-0 grid-cols-2 content-start gap-1 overflow-y-auto sm:grid-cols-3" data-testid="coverage-state-list">
        {US_STATES.map(([code, name]) => {
          const n = byState.get(code) ?? 0;
          const on = draft.includes(code);
          return (
            <li key={code} className="flex items-center gap-2 rounded-sm border border-border px-2 py-1 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => {
                    setDraft((cur) => (cur.includes(code) ? cur.filter((item) => item !== code) : [...cur, code]));
                  }}
                  aria-label={`Priority ${name}`}
                />
                <span className={`min-w-0 flex-1 truncate ${on ? "font-medium text-fg" : "text-fg"}`}>{name}</span>
                <span className={`shrink-0 tabular-nums ${n === 0 ? "text-muted" : "text-fg"}`}>{n}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </form>
  );
}

function AddBoard() {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(empty);
  const { dirty } = useDirtyForm({ value: draft, baseline: empty });
  const save = useMutation({
    mutationFn: () => saveJobFeedBoard({ data: draft }),
    onSuccess: () => {
      setDraft(empty);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const problem = draft.employer.trim().length > 0 && draft.employer.trim().length < 2 ? "Employer name is required." : null;
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <StickySaveBar
        dirty={dirty}
        pending={save.isPending}
        valid={!problem}
        error={save.isError ? (save.error as Error).message : problem}
        onSave={() => save.mutate()}
        onDiscard={() => setDraft(empty)}
        saveLabel="Add board"
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="feed-source">Source</Label>
          <Select id="feed-source" value={draft.source} onChange={(e) => setDraft({ ...draft, source: e.target.value as FeedSource })}>
            {FEED_SOURCES.map((source) => <option key={source} value={source}>{SOURCE_LABEL[source]}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="feed-token">Board token</Label>
          <Input id="feed-token" value={draft.token} maxLength={400} onChange={(e) => setDraft({ ...draft, token: e.target.value })} placeholder={draft.source === "usajobs" ? "Optional keyword" : draft.source === "jsonld" ? "https://example.com/careers/sitemap.xml" : "stripe"} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="feed-employer">Employer name</Label>
          <Input id="feed-employer" value={draft.employer} maxLength={160} onChange={(e) => setDraft({ ...draft, employer: e.target.value })} />
        </div>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
          Enabled
        </label>
      </div>
    </form>
  );
}

function ImportBoards() {
  const qc = useQueryClient();
  const [csv, setCsv] = useState("source,token,employer,enabled\ngreenhouse,example,Example Co,true\n");
  const csvImport = useMutation({
    mutationFn: () => importJobFeedCsv({ data: { csv } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const seed = useMutation({
    mutationFn: () => importJobFeedSeed(),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const result = csvImport.data;
  return (
    <div className="grid max-h-[calc(100vh-16rem)] gap-3 overflow-auto">
      <p className="text-sm text-muted">CSV columns: source, token, employer, and optional enabled. Aggregator boards are rejected.</p>
      <Label htmlFor="feed-csv">CSV</Label>
      <textarea id="feed-csv" className="min-h-32 w-full rounded-sm border border-border bg-bg p-3 text-sm text-fg" value={csv} onChange={(e) => setCsv(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => csvImport.mutate()} disabled={csvImport.isPending}>Import CSV</Button>
        <Button size="sm" variant="secondary" onClick={() => seed.mutate()} disabled={seed.isPending}>Add reviewed starter boards</Button>
      </div>
      {csvImport.isError ? <p className="text-sm text-danger">{(csvImport.error as Error).message}</p> : null}
      {result ? <p className="text-sm text-fg">Saved {result.saved}.{result.errors.length ? ` ${result.errors.join(" ")}` : ""}</p> : null}
      {seed.isError ? <p className="text-sm text-danger">{(seed.error as Error).message}</p> : null}
      {seed.isSuccess ? <p className="text-sm text-fg">Starter boards are on the list and turned on.</p> : null}
    </div>
  );
}
