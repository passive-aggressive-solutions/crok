/**
 * Server-only Pipeline reads. Forgejo and Proxmox stay here.
 * Caller must already have passed the owner/admin gate.
 */
import { readdir, stat } from "node:fs/promises";
import { instantIso } from "../../scripts/deploy-record-core.mjs";
import { getSql } from "./db.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import {
  forgejoConfigured,
  forgejoGet,
  forgejoNote,
  forgejoPath,
  type ForgejoRead,
} from "./pipeline-forgejo.ts";
import {
  deploysFromPeerRows,
  peerRowsFromDeploys,
  readPeerRows,
  type PeerRead,
} from "./pipeline-peer.ts";
import { discoverContainers, liveGet, readContainer, readNode } from "./pipeline-pve.ts";
import { pinnedRequest } from "./pipeline-tls.ts";
import { loadStageEvents } from "./pipeline-stage-events.server.ts";
import {
  BASELINE_RUNS,
  RANGE_RUN_LIMIT,
  RANGE_SPAN_MS,
  knownStageEvents,
  stageBaseline,
  type HistoryRange,
  type HistoryRun,
  type PipelineHistory,
} from "./pipeline-history-core.ts";
import { filterGuests, membershipNotice } from "./guest-membership-rules.ts";
import { readMemberEnv } from "./guest-membership.server.ts";
import {
  FORGEJO_NOTE_MISSING,
  PVE_NOTE_DOWN,
  PVE_NOTE_MISSING,
  buildTimeline,
  bytesToGb,
  coresUsed,
  deploySide,
  formatLead,
  jobsFromForgejoRuns,
  presentContainer,
  pullsFromPayload,
  recentChanges,
  sameSha,
  summarizeRunners,
  windowBounds,
  type ChartContainer,
  type ChartNode,
  type CiJob,
  type ForgePull,
  type HistoryDeploy,
  type HistoryStep,
  type LabelRow,
  type LxcRole,
  type PipelineHosts,
  type PipelineMembership,
  type PipelineTimeline,
  type RecordedDump,
  type Timeframe,
} from "./pipeline-core.ts";

export type { LabelRow, PipelineHosts, PipelineTimeline };

type DeployDb = {
  id: string | number;
  environment: string;
  sha: string;
  short_sha: string;
  started_at: unknown;
  finished_at: unknown;
  result: string;
  build_time?: unknown;
};

type StepDb = {
  deploy_id: string | number;
  name: string;
  status: string;
  started_at: unknown;
  finished_at: unknown;
  log: string;
};

type LabelDb = {
  node: string;
  vmid: number | string;
  display_name: string;
  role: string;
  hidden: boolean;
};

type SnapDb = {
  ts: unknown;
  node: string;
  vmid: number | string;
  cpu_avg: number | string;
  mem_avg: number | string;
  maxmem: number | string;
};

function asText(value: unknown): string {
  return value == null ? "" : String(value);
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

async function loadDeploys(limit = 40): Promise<{ rows: HistoryDeploy[]; error: string | null }> {
  try {
    const sql = await getSql();
    const rows = await sql.query<DeployDb>(
      `select id, environment, sha, short_sha, started_at, finished_at, result, build_time
       from deploys order by started_at desc limit $1`,
      [Math.max(1, Math.min(Math.floor(limit), 600))],
    );
    const ids = rows.map((row) => String(row.id));
    const steps = ids.length
      ? await sql.query<StepDb>(
          `select deploy_id, name, status, started_at, finished_at, log
           from deploy_steps where deploy_id = any($1::bigint[]) order by id`,
          [ids],
        )
      : [];
    const byId = new Map<string, HistoryStep[]>();
    for (const step of steps) {
      const key = String(step.deploy_id);
      const list = byId.get(key) ?? [];
      list.push({
        name: step.name,
        status: step.status,
        startedAt: instantIso(step.started_at) ?? "",
        finishedAt: instantIso(step.finished_at),
        log: step.log ?? "",
      });
      byId.set(key, list);
    }
    return {
      rows: rows.map((row) => ({
        id: String(row.id),
        environment: asText(row.environment),
        sha: asText(row.sha).toLowerCase(),
        shortSha: asText(row.short_sha),
        startedAt: instantIso(row.started_at) ?? new Date(0).toISOString(),
        finishedAt: instantIso(row.finished_at),
        result: asText(row.result),
        buildTime: instantIso(row.build_time),
        steps: byId.get(String(row.id)) ?? [],
      })),
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    return {
      rows: [],
      error: /deploys|42P01|does not exist/i.test(message)
        ? "Deploy history starts after migration 0101 is applied."
        : "Deploy history could not be read.",
    };
  }
}

async function loadLabels(): Promise<
  Map<string, { node: string; vmid: number; displayName: string; role: string; hidden: boolean }>
> {
  const map = new Map<
    string,
    { node: string; vmid: number; displayName: string; role: string; hidden: boolean }
  >();
  try {
    const sql = await getSql();
    const rows = await sql.query<LabelDb>(
      `select node, vmid, display_name, role, hidden from lxc_labels`,
    );
    for (const row of rows) {
      const vmid = Number(row.vmid);
      const node = asText(row.node);
      map.set(`${node}:${vmid}`, {
        node,
        vmid,
        displayName: asText(row.display_name),
        role: asText(row.role),
        hidden: row.hidden === true,
      });
    }
  } catch {
    /* labels are optional until migration 0152 */
  }
  return map;
}

async function loadSnapshots(sinceMs: number): Promise<SnapDb[]> {
  try {
    const sql = await getSql();
    return await sql.query<SnapDb>(
      `select ts, node, vmid, cpu_avg, mem_avg, maxmem
       from lxc_metric_hours where ts >= $1 order by ts`,
      [new Date(sinceMs).toISOString()],
    );
  } catch {
    return [];
  }
}

async function listDumps(dir: string): Promise<RecordedDump[]> {
  if (!dir) return [];
  try {
    const names = await readdir(dir);
    const dumps: RecordedDump[] = [];
    for (const name of names) {
      if (!name.endsWith(".dump") || name.startsWith(".")) continue;
      const info = await stat(`${dir}/${name}`);
      dumps.push({ name, at: new Date(info.mtimeMs).toISOString() });
      if (dumps.length >= 200) break;
    }
    return dumps;
  } catch {
    return [];
  }
}

type ForgeEnv = ReturnType<typeof readMetricsEnv>;

/** Actions runs for one commit. A failed read says why and returns no jobs. */
async function jobsForSha(
  env: ForgeEnv,
  sha: string,
): Promise<{ jobs: CiJob[]; read: ForgejoRead | null }> {
  const path = forgejoPath("runs", sha);
  if (!path) return { jobs: [], read: null };
  const read = await forgejoGet(path, env);
  if (!read.ok) return { jobs: [], read };
  return { jobs: read.status === 200 ? jobsFromForgejoRuns(read.body) : [], read };
}

export async function localPeerRows(): Promise<unknown> {
  const history = await loadDeploys();
  if (history.error) throw new Error("unavailable");
  return peerRowsFromDeploys(history.rows);
}

async function readStagingPeer(env: ReturnType<typeof readMetricsEnv>): Promise<PeerRead> {
  const request = async (url: string, init: { headers: Record<string, string> }) => {
    if (env.peerFingerprint) {
      return pinnedRequest(url, env.peerFingerprint, { headers: init.headers, timeoutMs: 8000 });
    }
    const res = await fetch(url, {
      headers: init.headers,
      signal: AbortSignal.timeout(8000),
    });
    return { status: res.status, body: await res.text() };
  };
  return readPeerRows(
    { url: env.peerUrl, token: env.peerToken, fingerprint: env.peerFingerprint },
    request,
  );
}

/** The pull request that Forgejo merged as this commit. 404 is a commit with no pull request. */
async function pullsFor(
  env: ForgeEnv,
  sha: string,
): Promise<{ pulls: ForgePull[]; read: ForgejoRead | null }> {
  const path = forgejoPath("pull", sha);
  if (!path) return { pulls: [], read: null };
  const read = await forgejoGet(path, env);
  if (!read.ok || read.status !== 200) return { pulls: [], read };
  return { pulls: pullsFromPayload([read.body]), read };
}

function pickSha(requested: string, deploys: HistoryDeploy[]): string {
  const raw = requested.trim().toLowerCase();
  if (raw) {
    const hit = deploys.find((row) => sameSha(row.sha, raw));
    if (hit) return hit.sha;
    if (/^[0-9a-f]{7,40}$/.test(raw)) return raw;
  }
  return deploys[0]?.sha ?? "";
}

export async function loadTimeline(input: {
  sha: string;
  timeframe: Timeframe;
  nowMs?: number;
}): Promise<PipelineTimeline> {
  const now = input.nowMs ?? Date.now();
  const env = readMetricsEnv();
  const history = await loadDeploys();
  const sha = pickSha(input.sha, history.rows);
  const bounds = windowBounds(input.timeframe, now);
  const configured = forgejoConfigured(env);
  let pulls: ForgePull[] = [];
  let jobs: CiJob[] = [];
  let windowJobs: CiJob[] = [];
  let forgejoNoteText: string | null = configured
    ? null
    : env.forgejoReadToken
      ? forgejoNote("bad-target")
      : FORGEJO_NOTE_MISSING;
  const pullsBySha = new Map<string, ForgePull[]>();
  if (configured) {
    const unique = [...new Set(history.rows.map((row) => row.sha).filter(Boolean))].slice(0, 8);
    const wanted = [...new Set([sha, ...unique].filter(Boolean))];
    let failed: ForgejoRead | null = null;
    for (const item of wanted) {
      const got = await pullsFor(env, item);
      if (got.read && !got.read.ok) failed ??= got.read;
      if (got.pulls.length) pullsBySha.set(item, got.pulls);
      if (sameSha(item, sha)) pulls = got.pulls;
    }
    // CI ran on the pull request head before the merge, and on main after it.
    const head = pulls.find((pull) => pull.headSha && !sameSha(pull.headSha, sha))?.headSha;
    const selected = await jobsForSha(env, sha);
    const onPull = head ? await jobsForSha(env, head) : { jobs: [], read: null };
    for (const part of [selected.read, onPull.read]) if (part && !part.ok) failed ??= part;
    jobs = [...onPull.jobs, ...selected.jobs];
    const recent = forgejoPath("recent");
    const windowed = recent ? await forgejoGet(recent, env) : null;
    if (windowed && !windowed.ok) failed ??= windowed;
    windowJobs = windowed?.ok && windowed.status === 200 ? jobsFromForgejoRuns(windowed.body) : [];
    if (failed && !failed.ok) forgejoNoteText = forgejoNote(failed.reason);
  }
  const dumps = await listDumps(env.backupDir);
  const related = history.rows.filter((row) => sameSha(row.sha, sha));
  let stagingNote: string | null = null;
  let stagingHint: string | null = null;
  let picture = related;
  if (!related.some((row) => deploySide(row.environment) === "staging")) {
    const peer = await readStagingPeer(env);
    if (!peer.ok) {
      stagingNote = "Staging not linked";
      stagingHint = "This server cannot read the staging deploy history.";
    } else {
      picture = [
        ...related,
        ...deploysFromPeerRows(peer.rows).filter((row) => sameSha(row.sha, sha)),
      ];
    }
  }
  const built = buildTimeline({
    sha,
    pulls,
    jobs,
    deploys: picture,
    dumps,
    forgejoConfigured: configured,
    // Test or stray events (a commit no pull request or deploy knows) never reach the chart.
    events: knownStageEvents(await loadStageEvents(), [
      sha,
      ...history.rows.map((row) => row.sha),
      ...pulls.flatMap((pull) => [pull.headSha, pull.mergeCommitSha]),
    ]),
    nowMs: now,
  });
  const changes = recentChanges(history.rows, pullsBySha);
  const runners = summarizeRunners(windowJobs.length ? windowJobs : jobs, bounds.start, bounds.end);
  return {
    sha,
    timeframe: input.timeframe,
    forgejoConfigured: configured,
    forgejoNote: forgejoNoteText,
    historyNote: history.error,
    stagingNote,
    stagingHint,
    changes,
    bars: built.bars,
    runners,
    leadLabel: formatLead(built.leadMinutes),
    backup: built.backup,
  };
}

/** Finished changes, built once. A change is settled once its post-deploy backup exists. */
const settledRuns = new Map<string, HistoryRun>();
const SETTLED_RUNS_MAX = 400;

/**
 * Pipeline > Timeline history: every change with a deploy in the window, built with the same rules as
 * the single-change timeline, plus per-stage medians over the last BASELINE_RUNS changes for the Live
 * estimate. Stage events count only for commits that match a known pull request or deploy.
 */
export async function loadHistory(input: {
  range: HistoryRange;
  until?: string | null;
  nowMs?: number;
}): Promise<PipelineHistory> {
  const now = input.nowMs ?? Date.now();
  const untilMs = input.until ? Date.parse(input.until) : NaN;
  const end = Number.isFinite(untilMs) ? Math.min(untilMs, now) : now;
  const start = end - RANGE_SPAN_MS[input.range];
  const env = readMetricsEnv();
  const history = await loadDeploys(
    input.range === "30d" ? 600 : input.range === "week" ? 300 : 120,
  );
  const configured = forgejoConfigured(env);
  let forgejoNoteText: string | null = configured
    ? null
    : env.forgejoReadToken
      ? forgejoNote("bad-target")
      : FORGEJO_NOTE_MISSING;
  // Newest first; one entry per commit with the time of its latest deploy.
  const bySha = new Map<string, HistoryDeploy[]>();
  for (const row of history.rows) {
    if (!row.sha) continue;
    const key = [...bySha.keys()].find((sha) => sameSha(sha, row.sha)) ?? row.sha;
    const list = bySha.get(key) ?? [];
    list.push(row);
    bySha.set(key, list);
  }
  const touches = (rows: HistoryDeploy[]) =>
    rows.some((row) => {
      const s = Date.parse(row.startedAt);
      const f = row.finishedAt ? Date.parse(row.finishedAt) : s;
      return s <= end && f >= start - 6 * 3_600_000;
    });
  const inWindow = [...bySha.entries()]
    .filter(([, rows]) => touches(rows))
    .slice(0, RANGE_RUN_LIMIT[input.range])
    .map(([sha]) => sha);
  const beforeEnd = [...bySha.entries()]
    .filter(([, rows]) => rows.some((row) => Date.parse(row.startedAt) <= end))
    .slice(0, BASELINE_RUNS)
    .map(([sha]) => sha);
  const wanted = [...new Set([...inWindow, ...beforeEnd])];
  const dumps = await listDumps(env.backupDir);
  const allEvents = await loadStageEvents();
  let peerRows: HistoryDeploy[] | null = null;
  let failed: ForgejoRead | null = null;
  const knownShas = new Set<string>(wanted);
  const built = new Map<string, HistoryRun>();
  const build = async (sha: string): Promise<void> => {
    const cached = settledRuns.get(sha);
    if (cached) {
      built.set(sha, cached);
      return;
    }
    let pulls: ForgePull[] = [];
    let jobs: CiJob[] = [];
    if (configured) {
      const got = await pullsFor(env, sha);
      if (got.read && !got.read.ok) failed ??= got.read;
      pulls = got.pulls;
      const head = pulls.find((pull) => pull.headSha && !sameSha(pull.headSha, sha))?.headSha;
      const selected = await jobsForSha(env, sha);
      const onPull = head ? await jobsForSha(env, head) : { jobs: [], read: null };
      for (const part of [selected.read, onPull.read]) if (part && !part.ok) failed ??= part;
      jobs = [...onPull.jobs, ...selected.jobs];
      for (const pull of pulls) {
        if (pull.headSha) knownShas.add(pull.headSha);
        if (pull.mergeCommitSha) knownShas.add(pull.mergeCommitSha);
      }
    }
    let rows = bySha.get(sha) ?? [];
    if (!rows.some((row) => deploySide(row.environment) === "staging")) {
      if (peerRows === null) {
        const peer = await readStagingPeer(env);
        peerRows = peer.ok ? deploysFromPeerRows(peer.rows) : [];
      }
      rows = [...rows, ...peerRows.filter((row) => sameSha(row.sha, sha))];
    }
    const timeline = buildTimeline({
      sha,
      pulls,
      jobs,
      deploys: rows,
      dumps,
      forgejoConfigured: configured,
      events: knownStageEvents(allEvents, [...knownShas, sha]),
      nowMs: now,
    });
    const pull = pulls[0];
    const run: HistoryRun = {
      sha,
      shortSha: rows[0]?.shortSha || sha.slice(0, 7),
      title: pull?.title ?? "",
      prNumber: pull?.number ?? null,
      bars: timeline.bars,
      leadMinutes: timeline.leadMinutes,
      leadLabel: formatLead(timeline.leadMinutes),
      backup: timeline.backup,
    };
    built.set(sha, run);
    const open = run.bars.some((bar) => bar.end === null);
    if (run.backup.state === "backed-up" && !open) {
      if (settledRuns.size >= SETTLED_RUNS_MAX) {
        const oldest = settledRuns.keys().next().value;
        if (oldest !== undefined) settledRuns.delete(oldest);
      }
      settledRuns.set(sha, run);
    }
  };
  // A few at a time, so a 30-day view does not flood Forgejo.
  for (let i = 0; i < wanted.length; i += 4) {
    await Promise.all(wanted.slice(i, i + 4).map((sha) => build(sha)));
  }
  const lastFailed = failed as ForgejoRead | null;
  if (lastFailed && !lastFailed.ok) forgejoNoteText = forgejoNote(lastFailed.reason);
  const runs = inWindow
    .map((sha) => built.get(sha))
    .filter((run): run is HistoryRun => Boolean(run));
  const baselineRuns = beforeEnd
    .map((sha) => built.get(sha))
    .filter((run): run is HistoryRun => Boolean(run));
  return {
    range: input.range,
    until: Number.isFinite(untilMs) && untilMs < now ? new Date(end).toISOString() : null,
    generatedAt: new Date(now).toISOString(),
    forgejoConfigured: configured,
    forgejoNote: forgejoNoteText,
    historyNote: history.error,
    runs,
    baseline: stageBaseline(baselineRuns),
  };
}

function snapshotsToContainers(
  rows: SnapDb[],
  labels: Awaited<ReturnType<typeof loadLabels>>,
): ChartContainer[] {
  const groups = new Map<string, SnapDb[]>();
  for (const row of rows) {
    const key = `${row.node}:${Number(row.vmid)}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const out: ChartContainer[] = [];
  for (const [key, points] of groups) {
    const [node, vmidText] = key.split(":");
    const vmid = Number(vmidText);
    const saved = labels.get(key) ?? null;
    const view = presentContainer({ node: node || "", vmid, pveName: "", saved });
    const last = points[points.length - 1];
    out.push({
      key: `c${vmid}`,
      node: node || "",
      vmid,
      name: view.displayName,
      role: view.role,
      hidden: view.hidden,
      maxcpu: 0,
      maxmem: num(last?.maxmem),
      usedCores: last ? num(last.cpu_avg) : null,
      usedMem: last ? num(last.mem_avg) : null,
      points: points
        .map((point) => ({
          t: Date.parse(instantIso(point.ts) ?? ""),
          cores: num(point.cpu_avg),
          mem: num(point.mem_avg),
          maxmem: num(point.maxmem),
        }))
        .filter((point) => Number.isFinite(point.t)),
    });
  }
  return out;
}

type Viewer = { owner: boolean; showNonMembers: boolean };

/**
 * Every container list on Pipeline goes through the membership filter here, on the server.
 * Snapshot rows from the database are filtered the same way as live Proxmox rows.
 */
async function membershipFilter(
  rows: readonly { node: string; vmid: number }[],
  viewer: Viewer,
  reachable: boolean,
): Promise<{
  keep: (row: { node: string; vmid: number }) => boolean;
  isMember: (row: { node: string; vmid: number }) => boolean;
  view: PipelineMembership;
}> {
  const { readMembership, isMember } = await import("./guest-membership.server.ts");
  const refs = rows.map((row) => ({ node: row.node, vmid: row.vmid, kind: "lxc" as const }));
  const read = reachable
    ? await readMembership(refs)
    : {
        state: readMemberEnv().publicKey ? ("unverifiable" as const) : ("not-configured" as const),
        cluster: "",
        checks: new Map(),
      };
  const visibility = {
    state: read.state,
    owner: viewer.owner,
    showNonMembers: viewer.showNonMembers,
  };
  const member = (row: { node: string; vmid: number }) =>
    isMember(read, { node: row.node, vmid: row.vmid, kind: "lxc" });
  const kept = new Set(
    filterGuests(
      rows.map((row) => ({ key: `${row.node}:${row.vmid}`, member: member(row) })),
      visibility,
    ).map((row) => row.key),
  );
  const uniq = new Set(rows.map((row) => `${row.node}:${row.vmid}`));
  const hidden = uniq.size - kept.size;
  return {
    keep: (row) => kept.has(`${row.node}:${row.vmid}`),
    isMember: member,
    view: {
      state: read.state,
      owner: viewer.owner,
      showNonMembers: viewer.owner && viewer.showNonMembers,
      hidden,
      notice: membershipNotice(visibility, hidden),
    },
  };
}

export async function loadHosts(input: {
  timeframe: Timeframe;
  nowMs?: number;
  viewer?: Viewer;
}): Promise<PipelineHosts> {
  const viewer: Viewer = input.viewer ?? { owner: false, showNonMembers: false };
  const now = input.nowMs ?? Date.now();
  const env = readMetricsEnv();
  const bounds = windowBounds(input.timeframe, now);
  const labels = await loadLabels();
  const history = await loadDeploys();
  const markers = history.rows
    .filter((row) => {
      const t = Date.parse(row.startedAt);
      return t >= bounds.start && t <= bounds.end;
    })
    .map((row) => ({
      t: Date.parse(row.startedAt),
      label: `${row.shortSha || row.sha.slice(0, 7)} ${deploySide(row.environment) === "production" ? "prod" : deploySide(row.environment) === "staging" ? "staging" : row.environment}`,
    }));
  const snaps = await loadSnapshots(bounds.start);
  const allSnaps = snapshotsToContainers(snaps, labels);
  if (!env.pve.ok) {
    const gate = await membershipFilter(allSnaps, viewer, false);
    const fromSnaps = allSnaps
      .filter(gate.keep)
      .map((row) => ({ ...row, member: gate.isMember(row) }));
    return {
      membership: gate.view,
      timeframe: input.timeframe,
      configured: false,
      reachable: false,
      note: PVE_NOTE_MISSING,
      source: fromSnaps.length ? "snapshots" : "none",
      containers: fromSnaps,
      nodes: [],
      markers,
      labels: labelRows(fromSnaps, labels),
    };
  }
  const pve = env.pve;
  const get = liveGet(pve.tokenId, pve.tokenSecret);
  let discovered;
  try {
    discovered = await discoverContainers(pve.hosts, get);
  } catch {
    discovered = { containers: [], reachable: false, note: PVE_NOTE_DOWN };
  }
  if (!discovered.reachable) {
    const gate = await membershipFilter(allSnaps, viewer, false);
    const fromSnaps = allSnaps
      .filter(gate.keep)
      .map((row) => ({ ...row, member: gate.isMember(row) }));
    return {
      membership: gate.view,
      timeframe: input.timeframe,
      configured: true,
      reachable: false,
      note: discovered.note || PVE_NOTE_DOWN,
      source: fromSnaps.length ? "snapshots" : "none",
      containers: fromSnaps,
      nodes: [],
      markers,
      labels: labelRows(fromSnaps, labels),
    };
  }
  const gate = await membershipFilter(discovered.containers, viewer, true);
  const fromSnaps = allSnaps.filter(gate.keep);
  const containers: ChartContainer[] = [];
  let rrd = 0;
  let fellBack = 0;
  const queue = discovered.containers.filter(gate.keep).slice(0, 40);
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      const ct = queue[cursor++]!;
      const saved = labels.get(`${ct.node}:${ct.vmid}`) ?? null;
      const view = presentContainer({ node: ct.node, vmid: ct.vmid, pveName: ct.name, saved });
      const snap =
        fromSnaps.find((row) => row.vmid === ct.vmid && row.node === ct.node)?.points ?? [];
      let points = snap;
      let current = null as Awaited<ReturnType<typeof readContainer>>["current"];
      try {
        const read = await readContainer(pve.hosts, get, ct.node, ct.vmid, input.timeframe);
        current = read.current;
        if (input.timeframe === "week" && snap.length) {
          fellBack += 1;
        } else if (read.points.length) {
          points = read.points.map((point) => ({
            t: point.t,
            cores: point.cores,
            mem: point.mem,
            maxmem: point.maxmem,
          }));
          rrd += 1;
        } else if (snap.length) fellBack += 1;
      } catch {
        if (snap.length) fellBack += 1;
      }
      const maxcpu = current?.cpus || ct.maxcpu;
      const maxmem = current?.maxmem || ct.maxmem;
      containers.push({
        key: `c${ct.vmid}`,
        node: ct.node,
        vmid: ct.vmid,
        name: view.displayName,
        role: view.role,
        hidden: view.hidden,
        maxcpu,
        maxmem,
        usedCores: current?.cores ?? coresUsed(ct.cpu, maxcpu),
        usedMem: current?.mem ?? ct.mem,
        points,
        member: gate.isMember(ct),
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
  const nodeNames = [...new Set(containers.map((row) => row.node))];
  const nodes: ChartNode[] = [];
  for (const node of nodeNames) {
    try {
      const read = await readNode(pve.hosts, get, node, input.timeframe);
      nodes.push({
        node,
        cpus: read.current?.cpus ?? null,
        memTotal: read.current?.memTotal ?? null,
        usedCores: read.current?.coresUsed ?? null,
        usedMem: read.current?.memUsed ?? null,
        points: read.points.map((point) => ({ t: point.t, cores: point.cores, mem: point.mem })),
      });
    } catch {
      nodes.push({ node, cpus: null, memTotal: null, usedCores: null, usedMem: null, points: [] });
    }
  }
  const source = rrd && fellBack ? "mixed" : rrd ? "rrd" : fromSnaps.length ? "snapshots" : "none";
  return {
    membership: gate.view,
    timeframe: input.timeframe,
    configured: true,
    reachable: true,
    note: source === "mixed" ? "Some containers are using saved hourly samples." : null,
    source,
    containers,
    nodes,
    markers,
    labels: labelRows(containers, labels),
  };
}

function labelRows(
  containers: ChartContainer[],
  labels: Awaited<ReturnType<typeof loadLabels>>,
): LabelRow[] {
  const seen = new Set<string>();
  const rows: LabelRow[] = [];
  for (const ct of containers) {
    const key = `${ct.node}:${ct.vmid}`;
    seen.add(key);
    const saved = labels.get(key) ?? null;
    const view = presentContainer({ node: ct.node, vmid: ct.vmid, pveName: ct.name, saved });
    rows.push({
      node: ct.node,
      vmid: ct.vmid,
      displayName: saved?.displayName || view.displayName,
      role: view.role,
      hidden: view.hidden,
      hint: view.hint,
      maxcpu: ct.maxcpu,
      maxmemGb: bytesToGb(ct.maxmem),
      member: ct.member,
    });
  }
  return rows.sort((a, b) => a.vmid - b.vmid || a.node.localeCompare(b.node));
}

export async function saveLabel(input: {
  node: string;
  vmid: number;
  displayName: string;
  role: LxcRole;
  hidden: boolean;
}): Promise<{ ok: true }> {
  const sql = await getSql();
  await sql.query(
    `insert into lxc_labels (node, vmid, display_name, role, hidden)
     values ($1, $2, $3, $4, $5)
     on conflict (node, vmid) do update set
       display_name = excluded.display_name,
       role = excluded.role,
       hidden = excluded.hidden`,
    [input.node, input.vmid, input.displayName.slice(0, 80), input.role, input.hidden],
  );
  return { ok: true };
}
