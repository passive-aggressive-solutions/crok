/**
 * Runners panel for Deploys > Pipeline. Pure: no network, no database, safe in the browser.
 *
 * Inputs come from two read-only Forgejo calls made by the runner refresh:
 *   GET /repos/{owner}/{repo}/actions/runners  (name, status offline | idle | active)
 *   GET /repos/{owner}/{repo}/actions/tasks    (one row per job: name, status, PR, start, end)
 * Forgejo 15 does not say which runner took which task through its API, so the panel
 * shows each runner's own state and, beside it, the jobs running now. When the token
 * may not list runners, runner tiles come from the configured map with an unknown state.
 */

/** Runner name to where it lives. Not a secret. Override with CROK_PIPELINE_RUNNER_MAP. */
export const DEFAULT_RUNNER_MAP =
  "crok-ci-fj=the deploy container node2;crok-ci-2-fj=CI container 2 node2;crok-ci-3-fj=CI container 2 node2;" +
  "crok-ci-4-fj=CI container 4 node1;crok-ci-5-fj=CI container 5 node1;crok-ci-6-fj=CI container 6 node1";

export type RunnerPlace = { name: string; where: string };

export type RunnerState = "busy" | "idle" | "offline" | "unregistered" | "unknown" | "stale";

/** One runner as the Forgejo container reported it. */
export type FeedRunner = {
  name: string;
  status: "online" | "offline" | "idle" | "active";
  busy: boolean;
  lastOnline: string | null;
};

/** The latest signed snapshot. receivedAt is the CROK server clock; snapshotAt is the sender's. */
export type RunnerFeed = { receivedAt: string; snapshotAt: string; runners: FeedRunner[] };

/** Where the tile states came from, so the page can show their age and judge staleness itself. */
export type RunnerFeedMeta = { receivedAt: string; snapshotAt: string };

/** A pushed snapshot older than this is not trusted. */
export const FEED_STALE_MS = 60_000;

export type RunnerRow = {
  name: string;
  where: string;
  state: RunnerState;
  version: string;
  /** False when Forgejo lists a runner the map does not name. */
  mapped: boolean;
  /** Set when the state came from the pushed feed: when CROK received it. */
  feedAt?: string;
};

export type RunnerJobStatus = "running" | "queued" | "passed" | "failed" | "cancelled" | "skipped";

export type RunnerJob = {
  id: number;
  workflow: string;
  job: string;
  prNumber: number | null;
  branch: string;
  status: RunnerJobStatus;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RunnerBoard = {
  generatedAt: string;
  /** "runners" when Forgejo listed the runners; "map" when only the configured map is known. */
  source: "runners" | "map";
  note: string;
  /** Set when tile states come from the pushed feed. */
  feed?: RunnerFeedMeta | null;
  runners: RunnerRow[];
  running: RunnerJob[];
  queued: number;
  recent: RunnerJob[];
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Drop control characters (below space, and DEL). */
function printable(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code !== 127) out += ch;
  }
  return out;
}
const RECENT_LIMIT = 12;
const RECENT_WINDOW_MS = 3 * 60 * 60 * 1000;

/** "name=where;name=where". Bad entries are dropped. At most 32. */
export function parseRunnerMap(text: string | null | undefined): RunnerPlace[] {
  const out: RunnerPlace[] = [];
  const seen = new Set<string>();
  for (const part of String(text ?? "").split(/[;\n]/)) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    const where = printable(part.slice(at + 1)).trim().slice(0, 40);
    if (!NAME.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, where });
    if (out.length >= 32) break;
  }
  return out;
}

function list(body: unknown, key: string): unknown[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") {
    const inner = (body as Record<string, unknown>)[key];
    if (Array.isArray(inner)) return inner;
  }
  return [];
}

function text(value: unknown, max = 120): string {
  return typeof value === "string" ? printable(value).slice(0, max) : "";
}

function when(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t) || t <= 0) return null;
  return new Date(t).toISOString();
}

export type RunnerListRead =
  | { ok: true; status: number; body: unknown }
  | { ok: false; reason: "no-token" | "bad-target" | "unreachable" | "refused" };

/**
 * What the Runners tab does with one runner-list read. runners is null when Forgejo gave no list;
 * note then says why when we know (a 404, or a refused token), and is empty for a plain outage.
 * source is which read it was: the repository list (CROK_FORGEJO_READ_TOKEN) or the organization
 * list (CROK_FORGEJO_RUNNER_TOKEN). Never names a token value.
 */
export function runnerListFromRead(
  read: RunnerListRead | null,
  source: "repo" | "org",
): { runners: ApiRunner[] | null; note: string } {
  if (!read) return { runners: null, note: "" };
  if (read.ok && read.status === 404)
    return {
      runners: null,
      note:
        source === "org"
          ? "This Forgejo has no runner list for the organization. Jobs come from the task list."
          : "This Forgejo has no runner list for the repository. Jobs come from the task list.",
    };
  if (read.ok && read.status === 200) return { runners: runnersFromApi(read.body), note: "" };
  if (!read.ok && read.reason === "refused")
    return {
      runners: null,
      note:
        source === "org"
          ? "Forgejo refused the organization runner list for CROK_FORGEJO_RUNNER_TOKEN (it needs read:organization on an organization owner). Runner tiles show the configured map; jobs come from the task list."
          : "Forgejo refused the runner list for this token. Runner tiles show the configured map; jobs come from the task list.",
    };
  return { runners: null, note: "" };
}

export type ApiRunner = { name: string; status: "offline" | "idle" | "active" | "unknown"; version: string };

/** Runner rows from GET .../actions/runners (an array, or { runners: [...] }). */
export function runnersFromApi(body: unknown): ApiRunner[] {
  const rows = list(body, "runners").length ? list(body, "runners") : list(body, "data");
  const out: ApiRunner[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const name = text(r.name, 64);
    if (!name) continue;
    const raw = text(r.status, 20).toLowerCase();
    const status = raw === "offline" || raw === "idle" || raw === "active" ? raw : "unknown";
    out.push({ name, status, version: text(r.version, 40) });
  }
  return out;
}

function jobStatus(raw: string): RunnerJobStatus {
  if (raw === "running") return "running";
  if (raw === "waiting" || raw === "blocked" || raw === "queued") return "queued";
  if (raw === "success") return "passed";
  if (raw === "failure") return "failed";
  if (raw === "cancelled") return "cancelled";
  return "skipped";
}

function workflowLabel(file: string): string {
  const base = file.replace(/\.ya?ml$/i, "");
  if (base === "ci") return "CI";
  if (base === "security") return "Security";
  return base || "Workflow";
}

/** Jobs from GET .../actions/tasks (one row per job attempt). */
export function jobsFromTasks(body: unknown): RunnerJob[] {
  const out: RunnerJob[] = [];
  for (const row of list(body, "workflow_runs")) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = Number(r.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    const branchRaw = text(r.head_branch, 120);
    const pr = /^#(\d{1,7})$/.exec(branchRaw);
    const status = jobStatus(text(r.status, 20).toLowerCase());
    const startedAt = when(r.run_started_at) ?? when(r.created_at);
    const finished = status === "running" || status === "queued" ? null : when(r.updated_at);
    out.push({
      id,
      workflow: workflowLabel(text(r.workflow_id, 80)),
      job: text(r.name, 80) || "Job",
      prNumber: pr ? Number(pr[1]) : null,
      branch: pr ? "" : branchRaw,
      status,
      startedAt: status === "queued" ? null : startedAt,
      finishedAt: finished,
    });
  }
  return out;
}

export function buildRunnerBoard(input: {
  places: RunnerPlace[];
  runners: ApiRunner[] | null;
  runnersNote?: string;
  jobs: RunnerJob[];
  now: string;
}): RunnerBoard {
  const nowMs = Date.parse(input.now);
  const byId = new Map<number, RunnerJob>();
  for (const job of input.jobs) if (!byId.has(job.id)) byId.set(job.id, job);
  const jobs = [...byId.values()];
  const running = jobs
    .filter((job) => job.status === "running")
    .sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  const queued = jobs.filter((job) => job.status === "queued").length;
  const recent = jobs
    .filter(
      (job) =>
        job.finishedAt &&
        job.status !== "skipped" &&
        (!Number.isFinite(nowMs) || nowMs - Date.parse(job.finishedAt) <= RECENT_WINDOW_MS),
    )
    .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))
    .slice(0, RECENT_LIMIT);

  const where = new Map(input.places.map((p) => [p.name, p.where]));
  let rows: RunnerRow[];
  let note = "";
  if (input.runners) {
    const listed = new Set<string>();
    rows = input.runners.map((r) => {
      listed.add(r.name);
      const state: RunnerState =
        r.status === "active" ? "busy" : r.status === "idle" ? "idle" : r.status === "offline" ? "offline" : "unknown";
      return { name: r.name, where: where.get(r.name) ?? "", state, version: r.version, mapped: where.has(r.name) };
    });
    for (const p of input.places) {
      if (!listed.has(p.name)) rows.push({ name: p.name, where: p.where, state: "unregistered", version: "", mapped: true });
    }
    const order = new Map(input.places.map((p, i) => [p.name, i]));
    rows.sort((a, b) => (order.get(a.name) ?? 999) - (order.get(b.name) ?? 999) || a.name.localeCompare(b.name));
  } else {
    rows = input.places.map((p) => ({ name: p.name, where: p.where, state: "unknown", version: "", mapped: true }));
    note = input.runnersNote || "Runner status is not readable with this token. Jobs below come from the Actions task list.";
  }
  return { generatedAt: input.now, source: input.runners ? "runners" : "map", note, runners: rows, running, queued, recent };
}

/** Compare boards without the read time, so a poll that saw nothing new pushes nothing. */
export function runnerSignature(board: RunnerBoard | null | undefined): string {
  return board ? JSON.stringify({ ...board, generatedAt: "" }) : "";
}

export function runnerStateLabel(state: RunnerState): string {
  if (state === "busy") return "Busy";
  if (state === "idle") return "Idle";
  if (state === "offline") return "Offline";
  if (state === "unregistered") return "Not registered";
  if (state === "stale") return "Unknown (status feed stale)";
  return "Unknown";
}

function feedAgeMs(receivedAt: string, nowMs: number): number {
  const at = Date.parse(receivedAt);
  return Number.isFinite(at) ? nowMs - at : Number.POSITIVE_INFINITY;
}

/** True when the pushed snapshot is older than 60 s (or its time is unreadable). */
export function runnerFeedStale(feed: RunnerFeedMeta | null | undefined, nowMs: number): boolean {
  return !!feed && feedAgeMs(feed.receivedAt, nowMs) > FEED_STALE_MS;
}

/** The state to show now. A row that came from the feed turns Unknown (stale) once the feed is old. */
export function runnerDisplayState(row: Pick<RunnerRow, "state" | "feedAt">, nowMs: number): RunnerState {
  if (row.feedAt && feedAgeMs(row.feedAt, nowMs) > FEED_STALE_MS) return "stale";
  return row.state;
}

function feedState(r: FeedRunner): RunnerState {
  if (r.status === "offline") return "offline";
  return r.busy || r.status === "active" ? "busy" : "idle";
}

/**
 * Lay the pushed runner snapshot over the board the runner refresh built (or over the map alone
 * when the poll is off). A board that already holds real runner states from Forgejo is left
 * alone. A fresh feed names each runner's state and marks mapped runners it did not list as
 * Not registered. A feed older than 60 s turns every tile Unknown (status feed stale).
 */
export function applyRunnerFeed(input: {
  board: RunnerBoard | null;
  feed: RunnerFeed | null;
  places: RunnerPlace[];
  now: string;
}): RunnerBoard | null {
  const { board, feed, places, now } = input;
  if (!feed || board?.source === "runners") return board;
  const base: RunnerBoard =
    board ?? buildRunnerBoard({ places, runners: null, runnersNote: "", jobs: [], now });
  const meta: RunnerFeedMeta = { receivedAt: feed.receivedAt, snapshotAt: feed.snapshotAt };
  const age = feedAgeMs(feed.receivedAt, Date.parse(now));
  const where = new Map(places.map((p) => [p.name, p.where]));
  if (age > FEED_STALE_MS) {
    const secs = Math.max(0, Math.round(age / 1000));
    return {
      ...base,
      source: "map",
      feed: meta,
      note: "Runner status feed is stale. The last push was " + (secs < 120 ? secs + " s" : Math.round(secs / 60) + " min") + " ago.",
      runners: places.map((p) => ({ name: p.name, where: p.where, state: "stale", version: "", mapped: true, feedAt: feed.receivedAt })),
    };
  }
  const listed = new Set<string>();
  const rows: RunnerRow[] = feed.runners.map((r) => {
    listed.add(r.name);
    return { name: r.name, where: where.get(r.name) ?? "", state: feedState(r), version: "", mapped: where.has(r.name), feedAt: feed.receivedAt };
  });
  for (const p of places) {
    if (!listed.has(p.name)) rows.push({ name: p.name, where: p.where, state: "unregistered", version: "", mapped: true, feedAt: feed.receivedAt });
  }
  const order = new Map(places.map((p, i) => [p.name, i]));
  rows.sort((a, b) => (order.get(a.name) ?? 999) - (order.get(b.name) ?? 999) || a.name.localeCompare(b.name));
  return { ...base, source: "runners", feed: meta, note: "", runners: rows };
}

/** "3m 07s" style elapsed time. */
export function elapsedLabel(fromIso: string | null, toMs: number): string {
  if (!fromIso) return "—";
  const start = Date.parse(fromIso);
  if (!Number.isFinite(start) || toMs < start) return "—";
  const s = Math.floor((toMs - start) / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m " + String(s % 60).padStart(2, "0") + "s";
  return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
}

export function jobWhere(job: Pick<RunnerJob, "prNumber" | "branch">): string {
  if (job.prNumber != null) return "#" + job.prNumber;
  return job.branch || "—";
}

/** Fixed board for tests and the screenshot. */
export function sampleRunnerBoard(now = "2026-12-13T22:20:00.000Z"): RunnerBoard {
  const at = (minAgo: number) => new Date(Date.parse(now) - minAgo * 60_000).toISOString();
  const jobs: RunnerJob[] = [
    { id: 9, workflow: "CI", job: "Tests (1/3)", prNumber: 109, branch: "", status: "running", startedAt: at(3.2), finishedAt: null },
    { id: 10, workflow: "CI", job: "Tests (2/3)", prNumber: 109, branch: "", status: "running", startedAt: at(3.1), finishedAt: null },
    { id: 11, workflow: "CI", job: "Production build", prNumber: 109, branch: "", status: "running", startedAt: at(1.4), finishedAt: null },
    { id: 12, workflow: "Security", job: "Security scan", prNumber: 109, branch: "", status: "queued", startedAt: null, finishedAt: null },
    { id: 8, workflow: "CI", job: "Typecheck", prNumber: 109, branch: "", status: "passed", startedAt: at(4), finishedAt: at(2.4) },
    { id: 7, workflow: "CI", job: "Schema drift", prNumber: 109, branch: "", status: "passed", startedAt: at(4), finishedAt: at(3.1) },
    { id: 6, workflow: "CI", job: "typecheck · test · build", prNumber: null, branch: "main", status: "passed", startedAt: at(31), finishedAt: at(31) },
    { id: 5, workflow: "CI", job: "Tests (3/3)", prNumber: null, branch: "main", status: "failed", startedAt: at(38), finishedAt: at(34) },
    { id: 4, workflow: "Security", job: "Security scan", prNumber: null, branch: "main", status: "passed", startedAt: at(40), finishedAt: at(36) },
  ];
  return buildRunnerBoard({
    places: parseRunnerMap(DEFAULT_RUNNER_MAP),
    runners: [
      { name: "crok-ci-fj", status: "active", version: "v13.2.2" },
      { name: "crok-ci-2-fj", status: "active", version: "v13.2.2" },
      { name: "crok-ci-3-fj", status: "idle", version: "v13.2.2" },
      { name: "crok-ci-4-fj", status: "active", version: "v13.2.2" },
      { name: "crok-ci-5-fj", status: "idle", version: "v13.2.2" },
      { name: "crok-ci-6-fj", status: "offline", version: "v13.2.2" },
    ],
    jobs,
    now,
  });
}
