/**
 * Pure rules for Diagnostics > Deploys > Pipeline.
 * No database, no sockets, and no process.env, so tests can load it directly.
 */
import { resultLabel, shortSha } from "./deploys-core.ts";
import { contrastRatio } from "./theme.ts";

export const FORGEJO_NOTE_MISSING = "Forgejo timings not configured";
export const PVE_NOTE_MISSING = "Proxmox metrics are not configured";
export const PVE_NOTE_DOWN = "Proxmox metrics are not reachable";
export const SNAPSHOT_KEEP_DAYS = 90;

export const LXC_ROLES = ["", "app", "db", "staging", "ci-runner", "egress", "other"] as const;
export type LxcRole = (typeof LXC_ROLES)[number];

export const LXC_ROLE_OPTIONS: { id: LxcRole; label: string }[] = [
  { id: "", label: "—" },
  { id: "app", label: "App" },
  { id: "db", label: "Database" },
  { id: "staging", label: "Staging" },
  { id: "ci-runner", label: "CI runner" },
  { id: "egress", label: "Egress" },
  { id: "other", label: "Other" },
];

export type Timeframe = "hour" | "day" | "week";

export class PipelineForbiddenError extends Error {
  readonly status = 403;
  constructor() {
    super("forbidden");
    this.name = "PipelineForbiddenError";
  }
}

/** Signed out is 401. Signed in without install ops is 403. Owner and admin pass. */
export function pipelineAccessStatus(input: {
  signedIn: boolean;
  installOps: boolean;
}): 200 | 401 | 403 {
  if (!input.signedIn) return 401;
  if (!input.installOps) return 403;
  return 200;
}

export type LxcDefault = {
  vmid: number;
  hostname: string;
  node: string;
  cores: number;
  memMib: number;
  role: LxcRole;
  detail: string;
};

/** Fallback names only. The live list still comes from Proxmox discovery. */
export const DEFAULT_LXC_LABELS: readonly LxcDefault[] = [
  {
    vmid: 871,
    hostname: "crok-app",
    node: "node1",
    cores: 4,
    memMib: 16160,
    role: "app",
    detail: "prod app",
  },
  {
    vmid: 872,
    hostname: "crok-db",
    node: "node1",
    cores: 4,
    memMib: 8192,
    role: "db",
    detail: "prod db + pgBackRest",
  },
  {
    vmid: 873,
    hostname: "crok-staging",
    node: "node2",
    cores: 4,
    memMib: 4096,
    role: "staging",
    detail: "staging app + db",
  },
  {
    vmid: 874,
    hostname: "crok-deploy",
    node: "node2",
    cores: 6,
    memMib: 10240,
    role: "ci-runner",
    detail: "runners crok-ci, crok-deploy",
  },
  {
    vmid: 881,
    hostname: "crok-ci",
    node: "node2",
    cores: 10,
    memMib: 10240,
    role: "ci-runner",
    detail: "crok-ci-2, crok-ci-3",
  },
  {
    vmid: 882,
    hostname: "crok-ci-4",
    node: "node1",
    cores: 8,
    memMib: 8192,
    role: "ci-runner",
    detail: "",
  },
  {
    vmid: 883,
    hostname: "crok-ci-5",
    node: "node1",
    cores: 8,
    memMib: 8192,
    role: "ci-runner",
    detail: "",
  },
  {
    vmid: 884,
    hostname: "crok-ci-6",
    node: "node1",
    cores: 8,
    memMib: 8192,
    role: "ci-runner",
    detail: "",
  },
  {
    vmid: 811,
    hostname: "files",
    node: "node2",
    cores: 2,
    memMib: 2048,
    role: "other",
    detail: "hidden by default",
  },
];

export function defaultByVmid(vmid: number): LxcDefault | null {
  return DEFAULT_LXC_LABELS.find((row) => row.vmid === vmid) ?? null;
}

/** CI runner capacity named by the default map: 40 cores and 44 GiB. */
export function defaultCiPool(): { cores: number; memMib: number; memGib: number } {
  let cores = 0;
  let memMib = 0;
  for (const row of DEFAULT_LXC_LABELS) {
    if (row.role !== "ci-runner") continue;
    cores += row.cores;
    memMib += row.memMib;
  }
  return { cores, memMib, memGib: memMib / 1024 };
}

export type SavedLabel = {
  node: string;
  vmid: number;
  displayName: string;
  role: string;
  hidden: boolean;
};

export function normalizeRole(value: string): LxcRole {
  const role = value.trim().toLowerCase();
  return (LXC_ROLES as readonly string[]).includes(role) ? (role as LxcRole) : "";
}

export function presentContainer(input: {
  node: string;
  vmid: number;
  pveName: string;
  saved: SavedLabel | null;
}): { displayName: string; role: LxcRole; hidden: boolean; hint: string } {
  const fallback = defaultByVmid(input.vmid);
  if (input.saved) {
    const name = input.saved.displayName.trim();
    return {
      displayName: name || fallback?.hostname || input.pveName || `CT ${input.vmid}`,
      role: normalizeRole(input.saved.role),
      hidden: input.saved.hidden,
      hint: fallback?.detail ?? "",
    };
  }
  if (fallback) {
    return {
      displayName: fallback.hostname,
      role: fallback.role,
      hidden: fallback.role === "other",
      hint: fallback.detail,
    };
  }
  return {
    displayName: input.pveName.trim() || `CT ${input.vmid}`,
    role: "",
    hidden: false,
    hint: "",
  };
}

export function normalizeFingerprint(value: string): string {
  return value.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
}

export type PinnedHost = { baseUrl: string; fingerprint: string };

/**
 * Fingerprints follow CROK_PVE_HOSTS by position, or host=fingerprint.
 * Each fingerprint is SHA-256 as colon-separated hex or plain hex.
 * A host with no fingerprint is left out. The secret is never copied into the reason.
 */
export function parsePveConfig(input: {
  hosts?: string | null;
  tokenId?: string | null;
  tokenSecret?: string | null;
  fingerprints?: string | null;
}):
  | { ok: true; hosts: PinnedHost[]; tokenId: string; tokenSecret: string }
  | { ok: false; reason: "missing" } {
  const tokenId = String(input.tokenId ?? "").trim();
  const tokenSecret = String(input.tokenSecret ?? "").trim();
  const hostList = splitList(String(input.hosts ?? ""));
  const pins = parseFingerprintList(String(input.fingerprints ?? ""));
  if (!tokenId || !tokenSecret || !hostList.length || !pins.length)
    return { ok: false, reason: "missing" };
  const hosts: PinnedHost[] = [];
  hostList.forEach((raw, index) => {
    const base = raw.trim().replace(/\/+$/, "");
    if (!/^https:\/\//i.test(base)) return;
    const named = pins.find((pin) => pin.host && hostKey(pin.host) === hostKey(base));
    const fingerprint =
      named?.fingerprint || (!pins.some((pin) => pin.host) ? pins[index]?.fingerprint : "") || "";
    if (normalizeFingerprint(fingerprint).length !== 64) return;
    hosts.push({ baseUrl: base, fingerprint: normalizeFingerprint(fingerprint) });
  });
  if (!hosts.length) return { ok: false, reason: "missing" };
  return { ok: true, hosts, tokenId, tokenSecret };
}

function hostKey(value: string): string {
  const text = value.trim().toLowerCase().replace(/\/+$/, "");
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    return `${url.hostname}:${url.port || "8006"}`;
  } catch {
    return text;
  }
}

function splitList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseFingerprintList(raw: string): { host: string; fingerprint: string }[] {
  return splitList(raw).map((entry) => {
    const eq = entry.indexOf("=");
    if (eq > 0) {
      const left = entry.slice(0, eq).trim();
      const right = normalizeFingerprint(entry.slice(eq + 1));
      if (right.length === 64 && !/^[0-9a-f]{64}$/i.test(normalizeFingerprint(left))) {
        return { host: left, fingerprint: right };
      }
    }
    return { host: "", fingerprint: normalizeFingerprint(entry) };
  });
}

export function pveAuthHeader(tokenId: string, tokenSecret: string): string {
  return `PVEAPIToken=${tokenId}=${tokenSecret}`;
}

export function redactSecrets(message: string, secrets: readonly string[]): string {
  let out = message;
  for (const secret of secrets) {
    const value = secret.trim();
    if (value.length < 4) continue;
    out = out.split(value).join("[redacted]");
  }
  return out;
}

export function finiteNumber(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "string" && /^nan$/i.test(value.trim())) return null;
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Cores in use. cpu is a fraction of maxcpu (or of guest cpus). */
export function coresUsed(cpu: number | null, maxcpu: number | null): number | null {
  if (cpu == null || maxcpu == null || maxcpu <= 0) return null;
  return cpu * maxcpu;
}

export function bytesToGb(bytes: number | null): number | null {
  if (bytes == null || bytes < 0) return null;
  return bytes / 1024 ** 3;
}

export function mibToBytes(mib: number): number {
  return mib * 1024 * 1024;
}

export type RrdPoint = {
  t: number;
  cpu: number | null;
  maxcpu: number | null;
  cores: number | null;
  mem: number | null;
  maxmem: number | null;
  memGb: number | null;
  maxmemGb: number | null;
  disk: number | null;
  maxdisk: number | null;
  diskread: number | null;
  diskwrite: number | null;
  netin: number | null;
  netout: number | null;
};

export function samplesFromRrd(body: unknown): RrdPoint[] {
  const rows = dataArray(body);
  const out: RrdPoint[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const time = finiteNumber(rec.time);
    if (time == null) continue;
    const cpu = finiteNumber(rec.cpu);
    const maxcpu = finiteNumber(rec.maxcpu);
    const mem = finiteNumber(rec.mem);
    const maxmem = finiteNumber(rec.maxmem);
    out.push({
      t: time * 1000,
      cpu,
      maxcpu,
      cores: coresUsed(cpu, maxcpu),
      mem,
      maxmem,
      memGb: bytesToGb(mem),
      maxmemGb: bytesToGb(maxmem),
      disk: finiteNumber(rec.disk),
      maxdisk: finiteNumber(rec.maxdisk),
      diskread: finiteNumber(rec.diskread),
      diskwrite: finiteNumber(rec.diskwrite),
      netin: finiteNumber(rec.netin),
      netout: finiteNumber(rec.netout),
    });
  }
  return out;
}

export type LxcCurrent = {
  status: string;
  name: string;
  cpu: number | null;
  cpus: number | null;
  cores: number | null;
  mem: number | null;
  maxmem: number | null;
  uptime: number | null;
};

export function lxcFromStatus(body: unknown): LxcCurrent | null {
  const data = dataObject(body);
  if (!data) return null;
  const cpu = finiteNumber(data.cpu);
  const cpus = finiteNumber(data.cpus);
  return {
    status: typeof data.status === "string" ? data.status : "",
    name: typeof data.name === "string" ? data.name : "",
    cpu,
    cpus,
    cores: coresUsed(cpu, cpus),
    mem: finiteNumber(data.mem),
    maxmem: finiteNumber(data.maxmem),
    uptime: finiteNumber(data.uptime),
  };
}

export type DiscoveredLxc = {
  node: string;
  vmid: number;
  name: string;
  status: string;
  maxcpu: number;
  maxmem: number;
  cpu: number | null;
  mem: number | null;
};

export function lxcsFromResources(body: unknown, defaultNode = ""): DiscoveredLxc[] {
  const out: DiscoveredLxc[] = [];
  for (const row of dataArray(body)) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    if (rec.type != null && rec.type !== "lxc") continue;
    const vmid = finiteNumber(rec.vmid);
    const node = (typeof rec.node === "string" ? rec.node.trim() : "") || defaultNode;
    if (vmid == null || !Number.isInteger(vmid) || vmid < 1 || !node) continue;
    out.push({
      node,
      vmid,
      name: typeof rec.name === "string" ? rec.name : "",
      status: typeof rec.status === "string" ? rec.status : "",
      maxcpu: finiteNumber(rec.maxcpu) ?? finiteNumber(rec.cpus) ?? 0,
      maxmem: finiteNumber(rec.maxmem) ?? 0,
      cpu: finiteNumber(rec.cpu),
      mem: finiteNumber(rec.mem),
    });
  }
  return out;
}

export function lxcsFromNodeList(node: string, body: unknown): DiscoveredLxc[] {
  return lxcsFromResources(body, node);
}

export type NodeCurrent = {
  node: string;
  cpus: number | null;
  coresUsed: number | null;
  memUsed: number | null;
  memTotal: number | null;
};

export function nodeFromStatus(node: string, body: unknown): NodeCurrent | null {
  const data = dataObject(body);
  if (!data) return null;
  const cpu = finiteNumber(data.cpu);
  const info =
    data.cpuinfo && typeof data.cpuinfo === "object"
      ? (data.cpuinfo as Record<string, unknown>)
      : {};
  const memory =
    data.memory && typeof data.memory === "object" ? (data.memory as Record<string, unknown>) : {};
  const cpus = finiteNumber(info.cpus) ?? finiteNumber(data.maxcpu);
  return {
    node,
    cpus,
    coresUsed: coresUsed(cpu, cpus),
    memUsed: finiteNumber(memory.used),
    memTotal: finiteNumber(memory.total),
  };
}

export type NodeRrdPoint = {
  t: number;
  cores: number | null;
  mem: number | null;
  memTotal: number | null;
};

export function nodeSamplesFromRrd(body: unknown, cpus: number | null): NodeRrdPoint[] {
  const out: NodeRrdPoint[] = [];
  for (const row of dataArray(body)) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const time = finiteNumber(rec.time);
    if (time == null) continue;
    const cpu = finiteNumber(rec.cpu);
    const maxcpu = finiteNumber(rec.maxcpu) ?? cpus;
    const mem = finiteNumber(rec.memused) ?? finiteNumber(rec.mem);
    const memTotal = finiteNumber(rec.memtotal) ?? finiteNumber(rec.maxmem);
    out.push({ t: time * 1000, cores: coresUsed(cpu, maxcpu), mem, memTotal });
  }
  return out;
}

export type HourSnapshot = {
  ts: string;
  node: string;
  vmid: number;
  cpuAvg: number;
  cpuMax: number;
  memAvg: number;
  memMax: number;
  maxmem: number;
};

export function hourStartMs(t: number): number {
  return Math.floor(t / 3_600_000) * 3_600_000;
}

export function downsampleHours(
  node: string,
  vmid: number,
  points: readonly RrdPoint[],
): HourSnapshot[] {
  const groups = new Map<number, RrdPoint[]>();
  for (const point of points) {
    const hour = hourStartMs(point.t);
    const list = groups.get(hour) ?? [];
    list.push(point);
    groups.set(hour, list);
  }
  const out: HourSnapshot[] = [];
  for (const [hour, rows] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const cores = rows.map((row) => row.cores).filter((n): n is number => n != null);
    const mem = rows.map((row) => row.mem).filter((n): n is number => n != null);
    const maxmem = rows.map((row) => row.maxmem).filter((n): n is number => n != null);
    if (!cores.length && !mem.length) continue;
    out.push({
      ts: new Date(hour).toISOString(),
      node,
      vmid,
      cpuAvg: cores.length ? avg(cores) : 0,
      cpuMax: cores.length ? Math.max(...cores) : 0,
      memAvg: mem.length ? avg(mem) : 0,
      memMax: mem.length ? Math.max(...mem) : 0,
      maxmem: maxmem.length ? Math.max(...maxmem) : 0,
    });
  }
  return out;
}

export function pruneBeforeMs(nowMs: number, keepDays = SNAPSHOT_KEEP_DAYS): number {
  return nowMs - keepDays * 24 * 60 * 60 * 1000;
}

export function snapshotIsStale(
  tsMs: number,
  nowMs: number,
  keepDays = SNAPSHOT_KEEP_DAYS,
): boolean {
  return tsMs < pruneBeforeMs(nowMs, keepDays);
}

function avg(values: number[]): number {
  return values.reduce((sum, n) => sum + n, 0) / values.length;
}

function dataArray(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== "object") return [];
  const data = (body as { data?: unknown }).data;
  return Array.isArray(data) ? data : [];
}

function dataObject(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== "object") return null;
  const data = (body as { data?: unknown }).data;
  if (data && typeof data === "object" && !Array.isArray(data))
    return data as Record<string, unknown>;
  return body as Record<string, unknown>;
}

export type ForgePull = {
  number: number;
  title: string;
  createdAt: string;
  mergedAt: string | null;
  mergeCommitSha: string;
  headSha: string;
};

export type CiJob = {
  id: number;
  name: string;
  workflow: string;
  runnerName: string;
  runnerGroup: string;
  startedAt: string | null;
  completedAt: string | null;
  conclusion: string;
  sha: string;
  /** Forgejo run event: pull_request or push. */
  event?: string;
};

export function pullsFromPayload(body: unknown): ForgePull[] {
  const rows = Array.isArray(body) ? body : [];
  const out: ForgePull[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const number = finiteNumber(rec.number);
    if (number == null) continue;
    const head =
      rec.head && typeof rec.head === "object" ? (rec.head as Record<string, unknown>) : {};
    out.push({
      number,
      title: typeof rec.title === "string" ? rec.title.slice(0, 200) : "",
      createdAt: typeof rec.created_at === "string" ? rec.created_at : "",
      mergedAt: typeof rec.merged_at === "string" ? rec.merged_at : null,
      mergeCommitSha:
        typeof rec.merge_commit_sha === "string" ? rec.merge_commit_sha.toLowerCase() : "",
      headSha: typeof head.sha === "string" ? head.sha.toLowerCase() : "",
    });
  }
  return out;
}

/** Forgejo reports an unset time as year 1. Anything before 2000 is not a time. */
function forgeTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1)) return null;
  return new Date(ms).toISOString();
}

const WORKFLOW_LABELS: Record<string, string> = {
  "ci.yml": "CI",
  "security.yml": "Security scan",
};

/** `ci.yml` is CI and `security.yml` is Security scan. Any other file keeps its name without `.yml`. */
export function workflowLabel(workflowId: string): string {
  const id = workflowId.trim().toLowerCase();
  return WORKFLOW_LABELS[id] ?? (id.replace(/\.ya?ml$/, "") || "Workflow");
}

function runConclusion(status: string): string {
  const s = status.trim().toLowerCase();
  if (s === "success" || s === "failure" || s === "cancelled" || s === "skipped") return s;
  return "";
}

/**
 * Forgejo Actions runs from GET /repos/{owner}/{repo}/actions/runs.
 * Each run is { id, workflow_id, commit_sha, event, status, started, stopped, created }.
 * `started` and `stopped` are the run's own clock. A run that never started falls back to
 * `created`. A run with no stop time is still running. Cancelled and skipped runs that never
 * started are left out.
 */
export function jobsFromForgejoRuns(body: unknown): CiJob[] {
  if (!body || typeof body !== "object") return [];
  const rows = (body as { workflow_runs?: unknown }).workflow_runs;
  if (!Array.isArray(rows)) return [];
  const out: CiJob[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const id = finiteNumber(rec.id);
    if (id == null) continue;
    const workflowId = typeof rec.workflow_id === "string" ? rec.workflow_id : "";
    const status = typeof rec.status === "string" ? rec.status : "";
    const startedAt = forgeTime(rec.started) ?? forgeTime(rec.created);
    if (!startedAt) continue;
    const conclusion = runConclusion(status);
    const stoppedAt = forgeTime(rec.stopped);
    out.push({
      id,
      name: workflowLabel(workflowId),
      workflow: workflowId,
      runnerName: "Forgejo Actions",
      runnerGroup: "",
      startedAt,
      completedAt: conclusion ? (stoppedAt ?? startedAt) : null,
      conclusion,
      sha: typeof rec.commit_sha === "string" ? rec.commit_sha.toLowerCase() : "",
      event: typeof rec.event === "string" ? rec.event : "",
    });
  }
  return out;
}

export function jobLane(job: Pick<CiJob, "workflow" | "name">): "ci" | "deb" | "skip" {
  const workflow = job.workflow.toLowerCase();
  const name = job.name.toLowerCase();
  if (
    (workflow.includes("deploy self-hosted") || workflow.includes("release")) &&
    (name.includes("deb") || name.includes("build and sign"))
  ) {
    return "deb";
  }
  if (workflow.includes("deploy") || workflow.includes("release")) return "skip";
  return "ci";
}

export function runnerKey(job: Pick<CiJob, "runnerName" | "runnerGroup">): string {
  return job.runnerName.trim() || job.runnerGroup.trim() || "unassigned";
}

export type StageLane =
  | "coder"
  | "pr"
  | "ci"
  | "wait-merge"
  | "merge"
  | "main-ci"
  | "deb"
  | "staging-dump"
  | "staging-install"
  | "staging-checks"
  | "prod-dump"
  | "prod-install"
  | "prod-checks"
  | "banner"
  | "post-backup"
  | "rollback";

export const LANE_ORDER: { id: StageLane; label: string }[] = [
  { id: "coder", label: "Coder run" },
  { id: "pr", label: "PR opened" },
  { id: "ci", label: "PR CI" },
  { id: "wait-merge", label: "Idle: waiting for merge OK" },
  { id: "merge", label: "Merge" },
  { id: "main-ci", label: "Main CI" },
  { id: "deb", label: "Deb build" },
  { id: "staging-dump", label: "Staging dump" },
  { id: "staging-install", label: "Staging install" },
  { id: "staging-checks", label: "Staging checks" },
  { id: "prod-dump", label: "Prod dump" },
  { id: "prod-install", label: "Prod install" },
  { id: "prod-checks", label: "Prod checks" },
  { id: "banner", label: "Site banner" },
  { id: "post-backup", label: "Post-deploy backup" },
  { id: "rollback", label: "Rollback" },
];

export type StageStatus = "ok" | "failed" | "running" | "rolled_back" | "skipped" | "unknown";

export const BAR_FILL: Record<StageStatus, string> = {
  ok: "#7d9b84",
  failed: "#c17a72",
  running: "#c4b08a",
  rolled_back: "#c17a72",
  skipped: "#6a7178",
  unknown: "#8b9198",
};

const INK_DARK = "#0c0e11";
const INK_LIGHT = "#f7f5f0";

/** Ink that stays at least AA against this bar fill. Skipped bars need the light ink. */
export function inkOn(fill: string): string {
  return contrastRatio(INK_DARK, fill) >= contrastRatio(INK_LIGHT, fill) ? INK_DARK : INK_LIGHT;
}

export type StageBar = {
  lane: StageLane;
  key: string;
  label: string;
  detail: string;
  runner: string;
  start: string;
  end: string | null;
  status: StageStatus;
  hint: string;
  /**
   * "idle" is a stretch where nobody and nothing is working (waiting for the merge word). It is drawn
   * as a faint dashed outline, never as a work bar. Absent means a work stage.
   */
  kind?: "stage" | "idle";
};

/**
 * Stages that the deploy scripts report with a start event and an end event
 * (POST /api/deploy-events). Dumps, installs and the rollback are not here:
 * `crok update` records those as deploy_steps rows that already carry both times.
 */
export const STAGE_EVENT_STAGES = [
  "deb",
  "staging-checks",
  "staging-login-check",
  "prod-login-check",
  "banner-on",
  "banner-off",
] as const;
export type StageEventStage = (typeof STAGE_EVENT_STAGES)[number];
export const STAGE_EVENT_PHASES = ["start", "end"] as const;
export type StageEventPhase = (typeof STAGE_EVENT_PHASES)[number];

export const STAGE_EVENT_INFO: Record<StageEventStage, { lane: StageLane; label: string }> = {
  deb: { lane: "deb", label: "Deb build" },
  "staging-checks": { lane: "staging-checks", label: "Staging checks" },
  "staging-login-check": { lane: "staging-checks", label: "Staging logged-in check" },
  "prod-login-check": { lane: "prod-checks", label: "Prod logged-in check" },
  "banner-on": { lane: "banner", label: "Banner on" },
  "banner-off": { lane: "banner", label: "Banner off" },
};

/** One row of pipeline_stage_events. `at` is an absolute instant (ISO, UTC). */
export type StageEvent = {
  sha: string;
  stage: StageEventStage;
  phase: StageEventPhase;
  status: "ok" | "failed";
  /** Pairs a start with its end when a stage ran more than once for one commit. */
  run: string;
  at: string;
  actor: string;
  note: string;
};

/** A start with no end older than this stops growing and is drawn as a mark with a warning. */
export const OPEN_STAGE_STALE_MS = 6 * 3_600_000;

export type PairedStage = {
  stage: StageEventStage;
  run: string;
  start: string | null;
  end: string | null;
  status: "ok" | "failed";
  actor: string;
  note: string;
};

/** Pair start and end events of one commit by (stage, run). A missing half stays null. */
export function pairStageEvents(events: readonly StageEvent[], sha: string): PairedStage[] {
  const groups = new Map<string, PairedStage>();
  for (const event of events) {
    if (!sameSha(event.sha, sha)) continue;
    if (!Number.isFinite(Date.parse(event.at))) continue;
    const key = `${event.stage}\u0000${event.run}`;
    let pair = groups.get(key);
    if (!pair) {
      pair = {
        stage: event.stage,
        run: event.run,
        start: null,
        end: null,
        status: "ok",
        actor: "",
        note: "",
      };
      groups.set(key, pair);
    }
    if (event.phase === "start") {
      if (!pair.start || Date.parse(event.at) < Date.parse(pair.start)) pair.start = event.at;
    } else {
      if (!pair.end || Date.parse(event.at) > Date.parse(pair.end)) pair.end = event.at;
      pair.status = event.status;
    }
    pair.actor = pair.actor || event.actor;
    pair.note = event.phase === "end" && event.note ? event.note : pair.note || event.note;
  }
  return [...groups.values()];
}

/**
 * Bars for the stages the scripts report. start and end: a duration bar. start only: running up to now,
 * until it is older than OPEN_STAGE_STALE_MS. end only (no start was sent): a mark, never a guessed length.
 */
export function stageEventBars(
  events: readonly StageEvent[],
  sha: string,
  nowMs: number,
): StageBar[] {
  const bars: StageBar[] = [];
  for (const pair of pairStageEvents(events, sha)) {
    const info = STAGE_EVENT_INFO[pair.stage];
    let start: string;
    let end: string | null;
    let status: StageStatus = pair.status === "failed" ? "failed" : "ok";
    let hint = "";
    if (pair.start && pair.end) {
      start = pair.start;
      end = pair.end;
      if (Date.parse(end) < Date.parse(start)) {
        end = start;
        hint = "The end time is before the start time";
      }
    } else if (pair.start) {
      start = pair.start;
      if (nowMs - Date.parse(start) <= OPEN_STAGE_STALE_MS) {
        end = null;
        status = "running";
      } else {
        end = start;
        status = "unknown";
        hint = "No end event was recorded";
      }
    } else if (pair.end) {
      start = pair.end;
      end = pair.end;
      hint = "Start not recorded, so this is a mark and not a duration";
    } else continue;
    bars.push({
      lane: info.lane,
      key: `event-${pair.stage}-${pair.run || "1"}`,
      label: info.label,
      detail: [pair.actor, pair.note].filter(Boolean).join(" · "),
      runner: "",
      start,
      end,
      status,
      hint,
    });
  }
  return bars;
}

export type HistoryStep = {
  name: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  log: string;
};

export type HistoryDeploy = {
  id: string;
  environment: string;
  sha: string;
  shortSha: string;
  startedAt: string;
  finishedAt: string | null;
  result: string;
  steps: HistoryStep[];
  /** When the package was built (build-info.json buildTime, stored with the deploy). */
  buildTime?: string | null;
};

export type RecordedDump = { name: string; at: string };

export function sameSha(a: string, b: string): boolean {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const n = Math.min(left.length, right.length);
  return n >= 7 && left.slice(0, n) === right.slice(0, n);
}

export function deploySide(environment: string): "staging" | "production" | "other" {
  const name = environment.trim().toLowerCase();
  if (name === "staging" || name.includes("stag")) return "staging";
  if (name === "production" || name === "prod" || name.includes("prod")) return "production";
  return "other";
}

function jobStatus(conclusion: string, completedAt: string | null): StageStatus {
  if (conclusion === "success") return "ok";
  if (conclusion === "failure" || conclusion === "cancelled" || conclusion === "timed_out")
    return "failed";
  if (conclusion === "skipped") return "skipped";
  if (!completedAt) return "running";
  return "unknown";
}

function stepStatus(status: string, result: string): StageStatus {
  if (result === "rolled_back") return "rolled_back";
  if (status === "ok") return "ok";
  if (status === "failed") return "failed";
  if (status === "running") return "running";
  if (status === "skipped") return "skipped";
  return "unknown";
}

export function buildTimeline(input: {
  sha: string;
  pulls: readonly ForgePull[];
  jobs: readonly CiJob[];
  deploys: readonly HistoryDeploy[];
  dumps: readonly RecordedDump[];
  forgejoConfigured: boolean;
  /** Start and end events posted by the deploy scripts (deb build, staging checks, banner). */
  events?: readonly StageEvent[];
  /** The clock for stages that are still open. Defaults to now. */
  nowMs?: number;
}): { bars: StageBar[]; leadMinutes: number | null; backup: PostDeployBackupStatus } {
  const bars: StageBar[] = [];
  const nowMs = input.nowMs ?? Date.now();
  const sha = input.sha.trim().toLowerCase();
  const pull = pickPull(input.pulls, sha);
  if (pull?.createdAt) {
    bars.push({
      lane: "pr",
      key: `pr-${pull.number}`,
      label: `PR #${pull.number}`,
      detail: pull.title,
      runner: "",
      start: pull.createdAt,
      end: pull.createdAt,
      status: "ok",
      hint: "",
    });
  }
  if (pull?.mergedAt) {
    bars.push({
      lane: "merge",
      key: `merge-${pull.number}`,
      label: "Merged",
      detail: pull.title,
      runner: "",
      start: pull.mergedAt,
      end: pull.mergedAt,
      status: "ok",
      hint: "",
    });
  }
  // CI on the deployed commit after the merge is Main CI. CI on the pull request head is PR CI.
  const onMain = (job: CiJob): boolean =>
    job.event === "push" && (job.sha ? sameSha(job.sha, sha) : true);
  for (const job of input.jobs) {
    const base = jobLane(job);
    if (base === "skip" || !job.startedAt) continue;
    const lane: StageLane = base === "ci" && onMain(job) ? "main-ci" : base;
    const runner = runnerKey(job);
    bars.push({
      lane,
      key: `${lane}-${job.id}`,
      label: job.name,
      detail: [
        [runner, job.runnerGroup].filter(Boolean).join(" · "),
        job.event === "push"
          ? "after merge, on main"
          : job.event === "pull_request"
            ? "on the pull request"
            : "",
      ]
        .filter(Boolean)
        .join(" · "),
      runner,
      start: job.startedAt,
      end: job.completedAt,
      status: jobStatus(job.conclusion, job.completedAt),
      hint: "",
    });
  }
  // The one stretch drawn as idle: PR CI finished green, and nobody has said merge yet. Both ends are
  // real timestamps. Every other gap stays blank, because blank means nothing was happening.
  const greenAt = pull?.mergedAt ? prCiGreenAt(input.jobs, onMain) : null;
  if (pull?.mergedAt && greenAt && Date.parse(pull.mergedAt) > Date.parse(greenAt)) {
    bars.push({
      lane: "wait-merge",
      key: `idle-merge-${pull.number}`,
      label: "Idle: waiting for merge OK",
      detail: "",
      runner: "",
      start: greenAt,
      end: pull.mergedAt,
      status: "unknown",
      hint: "PR CI was green. Nothing was running until the merge word.",
      kind: "idle",
    });
  }
  const mine = input.deploys.filter((row) => sameSha(row.sha, sha));
  for (const deploy of mine) {
    const side = deploySide(deploy.environment);
    if (side === "other") continue;
    const dump = deploy.steps.find((step) => step.name === "backup");
    const install = deploy.steps.find((step) => step.name === "install");
    const rollback = deploy.steps.find((step) => step.name === "rollback");
    if (dump) {
      bars.push(
        stepBar(side === "staging" ? "staging-dump" : "prod-dump", deploy, dump, "Pre-deploy dump"),
      );
    }
    if (install) {
      bars.push(
        stepBar(
          side === "staging" ? "staging-install" : "prod-install",
          deploy,
          install,
          "Install",
        ),
      );
    }
    if (rollback || deploy.result === "rolled_back") {
      bars.push({
        lane: "rollback",
        key: `rollback-${deploy.id}`,
        label: side === "staging" ? "Staging rollback" : "Prod rollback",
        detail: resultLabel(deploy.result),
        runner: "",
        start: rollback?.startedAt || deploy.finishedAt || deploy.startedAt,
        end: rollback?.finishedAt || deploy.finishedAt,
        status: "rolled_back",
        hint: "",
      });
    }
  }
  const reported = stageEventBars(input.events ?? [], sha, nowMs);
  // Reported start and end times beat the Forgejo job and the build-time mark for the same stage.
  const reportedLanes = new Set(reported.map((bar) => bar.lane));
  const kept = bars.filter((bar) => !(bar.lane === "deb" && reportedLanes.has("deb")));
  bars.length = 0;
  bars.push(...kept, ...reported);
  const built = debBuiltAt(mine);
  if (built && !bars.some((bar) => bar.lane === "deb")) {
    bars.push({
      lane: "deb",
      key: "deb-built",
      label: "Deb built",
      detail: "",
      runner: "",
      start: built,
      end: built,
      status: "ok",
      hint: "Package build time, recorded with the deploy. The start was not recorded.",
    });
  }
  const prodLive = prodInstallFinishedAt(mine);
  for (const dump of postDeployDumps(input.dumps, prodInstallFinishedAt(mine))) {
    bars.push({
      lane: "post-backup",
      key: `post-${dump.name}`,
      label: dump.name,
      detail: "Post-deploy backup",
      runner: "",
      start: dump.at,
      end: dump.at,
      status: "ok",
      hint: "",
    });
  }
  const openedIso = pull?.createdAt || "";
  const opened = openedIso ? Date.parse(openedIso) : NaN;
  const live = prodLive ? Date.parse(prodLive) : NaN;
  const leadMinutes =
    Number.isFinite(opened) && Number.isFinite(live) && live >= opened
      ? Math.round((live - opened) / 60_000)
      : null;
  const backup = postDeployBackupStatus(prodLive, postDeployDumps(input.dumps, prodLive), bars);
  return { bars, leadMinutes, backup };
}

/**
 * Post-deploy backup row status.
 * - "none": production has not been installed for this change, so the row keeps its old hint.
 * - "not-backed-up": prod is installed and no dump exists after the install yet.
 * - "backed-up": the first dump after the prod install exists; `at` is that dump's time.
 * "Backed up" is only ever reported from a dump record, never assumed.
 */
export type PostDeployBackupStatus =
  | { state: "none"; installedAt: null; at: null }
  | { state: "not-backed-up"; installedAt: string; at: null }
  | { state: "backed-up"; installedAt: string; at: string };

export function postDeployBackupStatus(
  installedAt: string | null,
  dumps: readonly RecordedDump[],
  bars: readonly StageBar[] = [],
): PostDeployBackupStatus {
  const live = installedAt ? Date.parse(installedAt) : NaN;
  if (!installedAt || !Number.isFinite(live)) return { state: "none", installedAt: null, at: null };
  // A rollback after the install means this version is no longer what prod runs.
  const rolledBack = bars.some(
    (bar) =>
      bar.lane === "rollback" && !/^staging/i.test(bar.label) && Date.parse(bar.start) >= live,
  );
  if (rolledBack) return { state: "none", installedAt: null, at: null };
  const first = dumps
    .map((dump) => Date.parse(dump.at))
    .filter((ms) => Number.isFinite(ms) && ms >= live)
    .sort((a, b) => a - b)[0];
  if (first == null) return { state: "not-backed-up", installedAt, at: null };
  return { state: "backed-up", installedAt, at: new Date(first).toISOString() };
}

/**
 * The stage timeline's time range: the deploy's own work, from the PR opening to the last real
 * work bar (or the latest running bar, passed in through `endOf`). The post-deploy backup is a
 * nightly dump hours later, so it never stretches the axis.
 */
export function stageAxisRange(
  bars: readonly StageBar[],
  endOf: (bar: StageBar) => string = (bar) => bar.end ?? bar.start,
): { min: number; max: number; span: number } | null {
  const times = bars
    .filter((bar) => bar.lane !== "post-backup")
    .flatMap((bar) => [Date.parse(bar.start), Date.parse(endOf(bar))])
    .filter(Number.isFinite);
  if (!times.length) return null;
  const min = Math.min(...times);
  const max = Math.max(...times);
  return { min, max, span: Math.max(max - min, 60_000) };
}

export type StageAxisTick = {
  /** Where the tick sits across the plot: 0 = left edge, 1 = right edge. */
  part: number;
  /** The time at that position. */
  t: number;
  anchor: "start" | "middle" | "end";
};

/** Left, middle and right axis ticks. Each label's position matches its own time, left to right. */
export function stageAxisTicks(min: number, span: number): StageAxisTick[] {
  return [
    { part: 0, t: min, anchor: "start" },
    { part: 0.5, t: min + span * 0.5, anchor: "middle" },
    { part: 1, t: min + span, anchor: "end" },
  ];
}

function pickPull(pulls: readonly ForgePull[], sha: string): ForgePull | null {
  const merged = pulls.find((pull) => pull.mergeCommitSha && sameSha(pull.mergeCommitSha, sha));
  if (merged) return merged;
  const head = pulls.find((pull) => pull.headSha && sameSha(pull.headSha, sha));
  return head ?? pulls[0] ?? null;
}

function stepBar(
  lane: StageLane,
  deploy: HistoryDeploy,
  step: HistoryStep,
  title: string,
): StageBar {
  const path =
    step.log
      .split(";")[0]
      ?.replace(/^backup\s+/i, "")
      .trim() ?? "";
  const start = step.startedAt || deploy.startedAt;
  let end = step.finishedAt;
  let status = stepStatus(step.status, deploy.result);
  let hint = "";
  if (!end && step.status === "running" && deploy.finishedAt) {
    // The deploy is over but this step was never closed. Do not keep it growing.
    end = deploy.finishedAt;
    status = "unknown";
    hint = "The deploy finished before this step was closed";
  } else if (end && Date.parse(end) === Date.parse(start)) {
    hint = "Recorded as one moment: the start time was not captured";
  }
  return {
    lane,
    key: `${lane}-${deploy.id}-${step.name}`,
    label: title,
    detail: [resultLabel(deploy.result), step.status, path].filter(Boolean).join(" · "),
    runner: "",
    start,
    end,
    status,
    hint,
  };
}

/**
 * When PR CI went green: the end of the last CI run, once every workflow's latest run on the pull request
 * succeeded. Skipped runs do not count. null when a run is still going, a latest run failed, or none ran.
 */
export function prCiGreenAt(
  jobs: readonly CiJob[],
  onMain: (job: CiJob) => boolean,
): string | null {
  const latest = new Map<string, CiJob>();
  for (const job of jobs) {
    if (jobLane(job) !== "ci" || !job.startedAt || onMain(job)) continue;
    if (job.conclusion === "skipped") continue;
    const prior = latest.get(job.workflow);
    if (!prior || Date.parse(job.startedAt) > Date.parse(prior.startedAt || "")) {
      latest.set(job.workflow, job);
    }
  }
  if (!latest.size) return null;
  let green = -Infinity;
  for (const job of latest.values()) {
    if (job.conclusion !== "success" || !job.completedAt) return null;
    green = Math.max(green, Date.parse(job.completedAt));
  }
  return Number.isFinite(green) ? new Date(green).toISOString() : null;
}

/** Earliest package build time stored on any deploy row for this change. */
export function debBuiltAt(deploys: readonly HistoryDeploy[]): string | null {
  let best: string | null = null;
  let bestMs = Infinity;
  for (const row of deploys) {
    const ms = row.buildTime ? Date.parse(row.buildTime) : NaN;
    if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1) || ms >= bestMs) continue;
    bestMs = ms;
    best = new Date(ms).toISOString();
  }
  return best;
}

export function prodLiveAt(deploys: readonly HistoryDeploy[]): string | null {
  const ok = deploys
    .filter(
      (row) =>
        deploySide(row.environment) === "production" && row.result === "ok" && row.finishedAt,
    )
    .sort((a, b) => Date.parse(a.finishedAt || "") - Date.parse(b.finishedAt || ""));
  return ok[0]?.finishedAt ?? null;
}

export function isPreUpdateDump(name: string): boolean {
  return /pre-update/i.test(name);
}

/** `crok-YYYYMMDD-HHMMSS` from backup.sh is a UTC instant (`date -u`). */
export function parseDumpStamp(name: string): number | null {
  const match = /crok-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/i.exec(name);
  if (!match) return null;
  const ms = Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
  return Number.isFinite(ms) ? ms : null;
}

export function dumpInstantMs(name: string, mtimeIso: string): number {
  const stamped = parseDumpStamp(name);
  if (stamped != null) return stamped;
  const at = Date.parse(mtimeIso);
  return Number.isFinite(at) ? at : NaN;
}

/** Install finished time of the first successful production deploy, else its finish. */
export function prodInstallFinishedAt(deploys: readonly HistoryDeploy[]): string | null {
  const ok = deploys
    .filter(
      (row) =>
        deploySide(row.environment) === "production" && row.result === "ok" && row.finishedAt,
    )
    .sort((a, b) => Date.parse(a.finishedAt || "") - Date.parse(b.finishedAt || ""));
  const first = ok[0];
  if (!first) return null;
  const install = first.steps.find((step) => step.name === "install" && step.finishedAt);
  return install?.finishedAt || first.finishedAt;
}

/** First dump created after production install finished. Pre-update names are skipped. */
export function postDeployDumps(
  dumps: readonly RecordedDump[],
  installFinished: string | null,
): RecordedDump[] {
  if (!installFinished) return [];
  const live = Date.parse(installFinished);
  if (!Number.isFinite(live)) return [];
  const ranked = dumps
    .filter((dump) => !isPreUpdateDump(dump.name))
    .map((dump) => ({ dump, ms: dumpInstantMs(dump.name, dump.at) }))
    .filter((row) => Number.isFinite(row.ms) && row.ms >= live)
    .sort((a, b) => a.ms - b.ms);
  const first = ranked[0];
  if (!first) return [];
  return [{ name: first.dump.name, at: new Date(first.ms).toISOString() }];
}

/** Duration on a stage bar: `42 s`, `3 m 10 s`. A zero span is `0 s`. */
export function formatStageSpan(start: string, end: string | null): string {
  const a = Date.parse(start);
  const b = Date.parse(end || start);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "";
  const seconds = Math.max(0, Math.round((b - a) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (minutes < 60) return rem ? `${minutes} m ${rem} s` : `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  const minRem = minutes % 60;
  return minRem ? `${hours} h ${minRem} m` : `${hours} h`;
}

export function formatLead(minutes: number | null): string {
  if (minutes == null) return "—";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (hours < 48) return rem ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const rh = hours % 24;
  return rh ? `${days}d ${rh}h` : `${days}d`;
}

export type ChangeRow = {
  sha: string;
  shortSha: string;
  at: string;
  title: string;
  leadLabel: string;
  prodResult: string;
};

export type PipelineTimeline = {
  sha: string;
  timeframe: Timeframe;
  forgejoConfigured: boolean;
  forgejoNote: string | null;
  historyNote: string | null;
  stagingNote: string | null;
  stagingHint: string | null;
  changes: ChangeRow[];
  bars: StageBar[];
  runners: RunnerStat[];
  leadLabel: string;
  /** Post-deploy backup row status. Absent on answers from an older server. */
  backup?: PostDeployBackupStatus;
};

export function recentChanges(
  deploys: readonly HistoryDeploy[],
  pullsBySha: ReadonlyMap<string, ForgePull[]>,
  limit = 12,
): ChangeRow[] {
  const seen = new Set<string>();
  const out: ChangeRow[] = [];
  const ordered = [...deploys].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  for (const deploy of ordered) {
    const sha = deploy.sha.trim().toLowerCase();
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    const related = ordered.filter((row) => sameSha(row.sha, sha));
    const pulls = pullsBySha.get(sha) ?? [];
    const { leadMinutes } = buildTimeline({
      sha,
      pulls,
      jobs: [],
      deploys: related,
      dumps: [],
      forgejoConfigured: pulls.length > 0,
    });
    const prod = related.find((row) => deploySide(row.environment) === "production");
    out.push({
      sha,
      shortSha: deploy.shortSha || shortSha(sha),
      at: deploy.startedAt,
      title: pulls[0]?.title ?? "",
      leadLabel: formatLead(leadMinutes),
      prodResult: prod?.result ?? "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

export type RunnerStat = { runner: string; group: string; jobs: number; busyMinutes: number };

export function summarizeRunners(
  jobs: readonly CiJob[],
  startMs: number,
  endMs: number,
): RunnerStat[] {
  const byRunner = new Map<string, RunnerStat>();
  for (const job of jobs) {
    if (jobLane(job) !== "ci" || !job.startedAt) continue;
    const start = Date.parse(job.startedAt);
    const end = job.completedAt ? Date.parse(job.completedAt) : endMs;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (end < startMs || start > endMs) continue;
    const key = runnerKey(job);
    const row = byRunner.get(key) ?? {
      runner: key,
      group: job.runnerGroup,
      jobs: 0,
      busyMinutes: 0,
    };
    const from = Math.max(start, startMs);
    const to = Math.min(end, endMs);
    row.jobs += 1;
    if (to > from) row.busyMinutes += (to - from) / 60_000;
    if (!row.group && job.runnerGroup) row.group = job.runnerGroup;
    byRunner.set(key, row);
  }
  return [...byRunner.values()]
    .map((row) => ({ ...row, busyMinutes: Math.round(row.busyMinutes * 10) / 10 }))
    .sort((a, b) => b.busyMinutes - a.busyMinutes || a.runner.localeCompare(b.runner));
}

export function windowBounds(frame: Timeframe, nowMs: number): { start: number; end: number } {
  const span = frame === "hour" ? 3_600_000 : frame === "day" ? 86_400_000 : 7 * 86_400_000;
  return { start: nowMs - span, end: nowMs };
}

export function cacheDecision(
  entry: { at: number } | undefined,
  now: number,
  ttlMs: number,
  budget: { remaining: number | null; resetAt: number | null },
  minRemaining = 8,
): "hit" | "fetch" | "hold" {
  const limited =
    budget.remaining != null &&
    budget.remaining < minRemaining &&
    budget.resetAt != null &&
    now < budget.resetAt;
  if (limited) return entry ? "hold" : "hold";
  if (entry && now - entry.at < ttlMs) return "hit";
  return "fetch";
}

export type HostAttempt =
  { ok: true; status: number; body: unknown } | { ok: false; status: number; error: string };

/** Try cluster hosts in list order. A token refusal stops. A dead host moves on. */
export async function firstReadyHost(
  hosts: readonly string[],
  get: (host: string) => Promise<HostAttempt>,
): Promise<{ host: string; body: unknown } | { error: string }> {
  let last = PVE_NOTE_DOWN;
  for (const host of hosts) {
    try {
      const result = await get(host);
      if (result.ok && result.status >= 200 && result.status < 300)
        return { host, body: result.body };
      if (result.status === 401 || result.status === 403)
        return { error: "Proxmox refused the token." };
      last = result.ok ? `HTTP ${result.status}` : result.error || last;
    } catch (err) {
      last = err instanceof Error ? err.message : PVE_NOTE_DOWN;
    }
  }
  return { error: last || PVE_NOTE_DOWN };
}

export type ChartPoint = {
  t: number;
  cores: number | null;
  mem: number | null;
  maxmem: number | null;
};

export type ChartContainer = {
  key: string;
  node: string;
  vmid: number;
  name: string;
  role: LxcRole;
  hidden: boolean;
  maxcpu: number;
  maxmem: number;
  usedCores: number | null;
  usedMem: number | null;
  points: ChartPoint[];
  /** Signed CROK member. False rows reach only the software owner with the toggle on. */
  member?: boolean;
};

export type ChartNode = {
  node: string;
  cpus: number | null;
  memTotal: number | null;
  usedCores: number | null;
  usedMem: number | null;
  points: { t: number; cores: number | null; mem: number | null }[];
};

export type LabelRow = {
  node: string;
  vmid: number;
  displayName: string;
  role: LxcRole;
  hidden: boolean;
  hint: string;
  maxcpu: number;
  maxmemGb: number | null;
  member?: boolean;
};

/** Guest membership for the Hosts and Names segments. Same rule as Diagnostics > Cluster. */
export type PipelineMembership = {
  state: "verified" | "not-configured" | "unverifiable";
  owner: boolean;
  showNonMembers: boolean;
  hidden: number;
  notice: string | null;
};

export type PipelineHosts = {
  timeframe: Timeframe;
  configured: boolean;
  reachable: boolean;
  note: string | null;
  source: "rrd" | "snapshots" | "mixed" | "none";
  containers: ChartContainer[];
  nodes: ChartNode[];
  markers: { t: number; label: string }[];
  labels: LabelRow[];
  membership?: PipelineMembership;
};

export type HostChart = {
  containers: {
    key: string;
    name: string;
    role: LxcRole;
    node: string;
    vmid: number;
    member?: boolean;
  }[];
  cpuRows: Record<string, number | null>[];
  memRows: Record<string, number | null>[];
  nodeKeys: string[];
  pool: { cores: number; memGb: number; usedCores: number; usedMemGb: number };
  nodes: {
    node: string;
    cores: number | null;
    usedCores: number | null;
    runnerCores: number;
    runnerUsed: number;
    memGb: number | null;
    usedMemGb: number | null;
    runnerMemGb: number;
    runnerUsedGb: number;
  }[];
  markers: { t: number; label: string }[];
};

export function seriesStepMs(times: readonly number[], fallback: number): number {
  const sorted = [...times].filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  const deltas: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const delta = sorted[i]! - sorted[i - 1]!;
    if (delta > 0) deltas.push(delta);
  }
  if (!deltas.length) return fallback;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)] || fallback;
}

export function buildHostChart(input: {
  containers: readonly ChartContainer[];
  nodes: readonly ChartNode[];
  markers: readonly { t: number; label: string }[];
  timeframe: Timeframe;
  includeHidden?: boolean;
}): HostChart {
  const visible = input.includeHidden
    ? input.containers
    : input.containers.filter((row) => !row.hidden);
  const fallback =
    input.timeframe === "hour" ? 60_000 : input.timeframe === "day" ? 1_800_000 : 3_600_000;
  const times = visible.flatMap((row) => row.points.map((point) => point.t));
  const step = seriesStepMs(times, fallback);
  const buckets = new Set<number>();
  for (const t of times) buckets.add(Math.floor(t / step) * step);
  const ordered = [...buckets].sort((a, b) => a - b);
  const filled = fillBuckets(ordered, step);
  const cpuRows: Record<string, number | null>[] = [];
  const memRows: Record<string, number | null>[] = [];
  for (const t of filled) {
    const cpu: Record<string, number | null> = { t };
    const mem: Record<string, number | null> = { t };
    for (const row of visible) {
      const point = pointAt(row.points, t, step);
      cpu[row.key] = point?.cores ?? null;
      mem[row.key] = point ? bytesToGb(point.mem) : null;
    }
    for (const node of input.nodes) {
      const point = node.points.find((item) => Math.floor(item.t / step) * step === t);
      cpu[`n:${node.node}`] = point?.cores ?? null;
      mem[`n:${node.node}`] = point ? bytesToGb(point.mem) : null;
    }
    cpuRows.push(cpu);
    memRows.push(mem);
  }
  let poolCores = 0;
  let poolMem = 0;
  let usedCores = 0;
  let usedMem = 0;
  for (const row of visible) {
    if (row.role !== "ci-runner") continue;
    poolCores += row.maxcpu;
    poolMem += row.maxmem;
    if (row.usedCores != null) usedCores += row.usedCores;
    if (row.usedMem != null) usedMem += row.usedMem;
  }
  const nodeNames = [
    ...new Set([...visible.map((row) => row.node), ...input.nodes.map((row) => row.node)]),
  ];
  const nodes = nodeNames.map((name) => {
    const live = input.nodes.find((row) => row.node === name);
    const runners = visible.filter((row) => row.node === name && row.role === "ci-runner");
    return {
      node: name,
      cores: live?.cpus ?? null,
      usedCores: live?.usedCores ?? null,
      runnerCores: runners.reduce((sum, row) => sum + row.maxcpu, 0),
      runnerUsed: runners.reduce((sum, row) => sum + (row.usedCores ?? 0), 0),
      memGb: bytesToGb(live?.memTotal ?? null),
      usedMemGb: bytesToGb(live?.usedMem ?? null),
      runnerMemGb: bytesToGb(runners.reduce((sum, row) => sum + row.maxmem, 0)) ?? 0,
      runnerUsedGb: bytesToGb(runners.reduce((sum, row) => sum + (row.usedMem ?? 0), 0)) ?? 0,
    };
  });
  return {
    containers: visible.map((row) => ({
      key: row.key,
      name: row.name,
      role: row.role,
      node: row.node,
      vmid: row.vmid,
      ...(row.member === false ? { member: false } : {}),
    })),
    cpuRows,
    memRows,
    nodeKeys: input.nodes.map((row) => `n:${row.node}`),
    pool: {
      cores: poolCores,
      memGb: bytesToGb(poolMem) ?? 0,
      usedCores: Math.round(usedCores * 10) / 10,
      usedMemGb: Math.round((bytesToGb(usedMem) ?? 0) * 10) / 10,
    },
    nodes,
    markers: input.markers.filter(
      (mark) => filled.length && mark.t >= filled[0]! && mark.t <= filled[filled.length - 1]!,
    ),
  };
}

function pointAt(points: readonly ChartPoint[], bucket: number, step: number): ChartPoint | null {
  return points.find((point) => Math.floor(point.t / step) * step === bucket) ?? null;
}

function fillBuckets(buckets: number[], step: number): number[] {
  if (buckets.length < 2) return buckets;
  const out: number[] = [];
  for (let i = 0; i < buckets.length; i++) {
    const current = buckets[i]!;
    if (i > 0) {
      const prev = buckets[i - 1]!;
      const holes = Math.round((current - prev) / step) - 1;
      if (holes > 0 && holes <= 6) {
        for (let h = 1; h <= holes; h++) out.push(prev + h * step);
      }
    }
    out.push(current);
  }
  return out;
}

/** Device clock without a zone suffix, so the axis does not print a zone name. */
export function formatDeviceAxis(ms: number, timeZone?: string): string {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "";
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  if (timeZone) options.timeZone = timeZone;
  return new Intl.DateTimeFormat("en-US", options).format(date).replace(/[\u202f\u00a0]/g, " ");
}

export function formatBusy(minutes: number): string {
  if (minutes < 1) return `${Math.round(minutes * 10) / 10} min`;
  if (minutes < 60) return `${Math.round(minutes * 10) / 10} min`;
  const hours = Math.floor(minutes / 60);
  const rem = Math.round(minutes % 60);
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}

export function round1(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return (Math.round(n * 10) / 10).toString();
}
