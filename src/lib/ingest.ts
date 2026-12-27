import { createServerFn } from "@tanstack/react-start";
import { receiptApprovalStatus, receiptApprovalsOn as approvalsOn } from "@/lib/approvals-settings";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { insertExpenseRow } from "@/lib/expense-access-core";
import { requireModuleEdit, requireModuleRead } from "@/lib/module-access";
import { assertModalixReads, readBidScanFor } from "@/lib/bid-scan-core";
import { shopUserIds } from "@/lib/approvals-settings";
import { requireShopScoreCard } from "@/lib/scorecards-core";
import {
  applyGpuBidResult,
  claimBidDocument,
  gpuClaimDecision,
  stampGpuClaim,
} from "@/lib/gpu-bid";
import { labGpuPauseFor } from "@/lib/lab-gpu-core";
import {
  GPU_BID_HOLDER,
  GPU_RECEIPT_HOLDER,
  heartbeatGpuLease,
  readGpuLease,
  reclaimStaleGpuWork,
  releaseGpuLease,
  retargetGpuLease,
  tryAcquireGpuLease,
  type Query as GpuQuery,
} from "@/lib/gpu-lease";
import { noteChange } from "@/lib/changelog";
import { formatTempC, tempUnitFor, type TempUnit } from "@/lib/user-prefs";
import { discardUpload, readOwnedUpload } from "@/lib/file-chunks";
import { noteAccess } from "@/lib/ai-docs-core";
import { gpuImageWaitSeconds } from "@/lib/ai-speed";
import { aiShopQuery } from "@/lib/ai-scope";
import { claimNextModalix, claimNextReceipt, matchRowShop, resolveDocumentShop } from "@/lib/document-shop";
import { receiptQueueAheadSql } from "@/lib/gpu-fairness";
import { getSql, type Sql } from "@/lib/db";
import { moduleForDocument } from "@/lib/module-files";
import { getModuleFile, putModuleFile } from "@/lib/module-volume";
import { lanExpenseUrl } from "../../scripts/config-registry.mjs";
import { attachmentDir } from "@/lib/attach-dir";
import { contentTypeForName, requestMaxBytes } from "@/lib/upload-limit";
import { findChargeProject } from "@/lib/charge-jobs";
import { accelLive } from "@/lib/rack-fault";
import { parseSentinel } from "@/lib/sentinel";
import { carryForwardSentinel, gpuHeartbeatNote, hasFreshSentinel } from "@/lib/telemetry-core";
import { clearWriterFault, noteWriterFault } from "@/lib/writer-fault";
import {
  compareReads,
  gateModalixRead,
  MAX_READ_ERRORS,
  MODALIX_FALLBACK_SECONDS,
  MODALIX_MAX_TRIES,
  modalixReceiptMode,
  modalixServesReceipts,
  receiptTotalBlocked,
  normalizeModalixFacts,
  readReceiptSlip,
  reviewVendor,
  suggestionHint,
  toIsoDate,
  TOTAL_SUGGESTED_REASON,
  trustReceiptRead,
  SHADOW_LOOKBACK_DAYS,
  VENDOR_REVIEW_REASON,
  vendorNeedsPick,
  type ModalixMode,
} from "@/lib/receipt-rules";

export const CHARGE_CATEGORIES = [
  "Labor",
  "Material",
  "Equipment",
  "Subcontract",
  "Freight",
  "Permits & Fees",
  "Rental",
  "Consumables",
  "Misc",
] as const;
export const DOC_KINDS = ["expense", "account", "bid"] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export const DOC_SCOPES = ["job", "person"] as const;
export type DocScope = (typeof DOC_SCOPES)[number];
export const DOC_STATUSES = ["queued", "ocr", "extracted", "posted", "rejected"] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];

export type DocFacts = {
  vendor?: string;
  amount?: number;
  spentOn?: string;
  costCode?: string;
  jobNumber?: string;
  personName?: string;
  category?: string;
  summary?: string;
  /** Receipt detail beside amount (= total paid). Stored in the facts JSON. */
  subtotal?: number;
  tax?: number;
  pay?: string;
  /** Last four digits printed on the card line. Facts JSON only. */
  payLast4?: string;
  /** The total was inferred because the slip had no Total / Amount paid / Amount due line. */
  suggested?: boolean;
  docKind?: "receipt" | "invoice" | "takeoff" | "timesheet" | "bid-packet" | "other";
  pageCount?: number;
  overall?: number;
  bidName?: string;
  /** Empty packets store null. The ingest form does not ask for a client. */
  client?: string | null;
  matched?: string[];
  gaps?: string[];
  /** A person must check this read before it posts (e.g. reviewReason "vendor unreadable"). */
  needsReview?: boolean;
  reviewReason?: string;
  /** Machine-read vendor that failed the vendor rules; shown to the reviewer, never posted. */
  vendorRejected?: string;
};

export type IngestDevice = {
  id: "edgekit" | "gpu";
  label: string;
  role: "ingest" | "digest";
  live: boolean;
  ageSec: number | null;
  /** ISO time of the last POST. Null until the device has checked in once. */
  seenAt: string | null;
  note: string;
  queue: number;
  stats: Record<string, string | number>;
  series: number[];
};

export type ShopDocument = {
  id: number;
  scope: DocScope;
  status: DocStatus;
  filename: string;
  projectId: number | null;
  jobNumber: string;
  jobName: string;
  employeeId: number | null;
  personName: string;
  ocrText: string;
  facts: DocFacts;
  ingestDevice: string;
  digestDevice: string;
  createdAt: string;
  updatedAt: string;
  kind: DocKind;
  industryId: number | null;
  scoreCardId: number | null;
  scoreLines: { name: string; score: number }[];
  /** Expense receipts still queued ahead of this one (all accounts). Only set by listDocuments while queued. */
  queueAhead?: number | null;
  /** Times a reader failed and put this receipt back in line. Only set by listDocuments. */
  readErrors?: number;
};

export type ExpenseItem = {
  id: number;
  projectId: number;
  jobNumber: string;
  jobName: string;
  vendor: string;
  amount: number;
  spentOn: string;
  costCode: string;
  notes: string;
  documentId: number | null;
  filename: string;
  scan: string;
  /** Paid with the employee's own card; the shop owes them back. */
  personal: boolean;
};

export type AccountItem = {
  employeeId: number | null;
  personName: string;
  category: string;
  amount: number;
  spentOn: string;
  notes: string;
  documentId: number | null;
  id: number;
};

let ready = false;

export async function ensureIngest() {
  if (ready) return;
  const sql = await getSql();
  await sql.query(
    `insert into ingest_devices (id, label, role, payload)
     values
       ('gpu', 'NODE-1 24GB GPU', 'digest', '{"host":"node1"}'),
       ('edgekit', 'EdgeKit Modalix DevKit', 'ingest', '{"host":"192.0.2.82","hostname":"modalix"}')
     on conflict (id) do nothing`,
  );
  ready = true;
}

export function ingestWorkerToken(): string | undefined {
  const v = (process.env.INGEST_TOKEN || process.env.UPS_INGEST_TOKEN || "").trim();
  return v || undefined;
}

export function ingestTokenConfigured(): boolean {
  return Boolean(ingestWorkerToken());
}

export function ingestTokenOk(header: string | null): boolean {
  const expected = ingestWorkerToken();
  if (!expected || !header) return false;
  const got = header.startsWith("Bearer ") ? header.slice(7).trim() : header.trim();
  return got === expected;
}

function parseFacts(raw: string): DocFacts {
  try {
    const v = JSON.parse(raw || "{}") as DocFacts;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function parseStats(raw: string): Record<string, string | number> {
  try {
    const v = JSON.parse(raw || "{}") as Record<string, unknown>;
    const out: Record<string, string | number> = {};
    if (!v || typeof v !== "object") return out;
    for (const [k, val] of Object.entries(v)) {
      if (typeof val === "string" || typeof val === "number") out[k] = val;
    }
    return out;
  } catch {
    return {};
  }
}

function ageSec(seen: string | null): number | null {
  if (!seen) return null;
  const t = Date.parse(seen);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 1000));
}

function seenIso(seen: string | Date | null): string | null {
  if (seen == null || seen === "") return null;
  const t = seen instanceof Date ? seen.getTime() : Date.parse(String(seen));
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

function numStat(stats: Record<string, string | number> | undefined, ...keys: string[]): number {
  if (!stats) return 0;
  for (const key of keys) {
    const v = Number(stats[key]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return 0;
}

/** Watts this POST actually carried. A liveness pulse is not a power reading. */
function postedWatts(stats: Record<string, string | number> | undefined): number {
  if (!stats) return 0;
  const direct = numStat(stats, "powerW", "watts", "power", "power_w");
  if (direct > 0) return direct;
  const snap = parseSentinel(stats);
  const cur = snap?.power?.current;
  return typeof cur === "number" && cur > 0 ? cur : 0;
}

/** Watts the device actually posted. Never invent an envelope. */
export function exposedPowerW(
  _device: "gpu" | "edgekit",
  stats: Record<string, string | number> | undefined,
): number {
  const raw = numStat(stats, "powerW", "watts", "power", "power_w");
  return raw > 0 ? Math.round(raw * 10) / 10 : 0;
}

function gpuPulseNote(
  stats: Record<string, string | number>,
  live: boolean,
  age: number | null,
  unit: TempUnit,
  seenAt: string | null,
): string {
  if (!live) return gpuHeartbeatNote({ live: false, seenAt });
  const bits: string[] = [];
  if (stats.utilPct != null) bits.push(`${Number(stats.utilPct)}% util`);
  if (stats.tempC != null) bits.push(formatTempC(Number(stats.tempC), unit));
  const watts = exposedPowerW("gpu", stats);
  if (watts > 0) bits.push(`${watts} W`);
  if (age != null) bits.push(`${age}s`);
  return bits.join(" · ") || "Digest live";
}

function edgekitPulseNote(
  stats: Record<string, string | number>,
  live: boolean,
  age: number | null,
  unit: TempUnit,
): string {
  if (!live) return "Modalix DevKit 192.0.2.82 — waiting on Sentinel";
  const bits: string[] = [];
  const sensors = Number(stats.metricCount || stats.sensorCount || 0);
  if (sensors > 0) bits.push(`${sensors} sensors`);
  if (stats.tempC != null) bits.push(formatTempC(Number(stats.tempC), unit));
  const watts = exposedPowerW("edgekit", stats);
  if (watts > 0) bits.push(`${watts} W`);
  if (stats.source === "sentinel") bits.push("Sentinel");
  if (typeof stats.hostname === "string" && stats.hostname) bits.push(stats.hostname);
  if (age != null) bits.push(`${age}s`);
  return bits.join(" · ") || "DevKit live";
}

function enrichFromSentinel(stats: Record<string, string | number>): Record<string, string | number> {
  const snap = parseSentinel(stats);
  if (!snap) return stats;
  if (!exposedPowerW("edgekit", stats) && snap.power?.current) {
    stats.powerW = Math.round(Number(snap.power.current) * 10) / 10;
  }
  if (Array.isArray(snap.metrics) && snap.metrics.length) {
    stats.metricCount = snap.metrics.length;
  }
  const nVals = snap.latest?.values ? Object.keys(snap.latest.values).length : 0;
  if (nVals) stats.sensorCount = nVals;
  if (snap.power?.average != null && Number.isFinite(snap.power.average)) {
    stats.powerAvgW = Math.round(Number(snap.power.average) * 10) / 10;
  }
  if (snap.power?.peak != null && Number.isFinite(snap.power.peak)) {
    stats.powerPeakW = Math.round(Number(snap.power.peak) * 10) / 10;
  }
  if (typeof snap.power?.profile === "string" && snap.power.profile) {
    stats.powerProfile = snap.power.profile;
  }
  return stats;
}

export async function applyGpuHeartbeat(
  stats: Record<string, string | number>,
  label?: string,
): Promise<IngestDevice | null> {
  await applyWorkerIngest({
    kind: "heartbeat",
    device: "gpu",
    label: label || "NODE-1 24GB GPU",
    stats,
  });
  const devices = await listDevices();
  return devices.find((d) => d.id === "gpu") ?? null;
}

export const deskPulse = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ device: z.enum(["gpu", "edgekit"]) }).parse(input))
  .handler(async ({ data }) => {
    await ensureIngest();
    const devices = await listDevices();
    return devices.find((d) => d.id === data.device) ?? null;
  });

export type WorkerIngest = {
  kind: "heartbeat" | "ocr" | "digest" | "sentinel";
  device: "edgekit" | "gpu";
  label?: string;
  stats?: Record<string, string | number>;
  text?: string;
  facts?: DocFacts;
  documentId?: number;
  scope?: string;
};

export async function applyWorkerIngest(body: WorkerIngest): Promise<{ ok: true }> {
  await ensureIngest();
  const sql = await getSql();
  const id = body.device === "gpu" ? "gpu" : "edgekit";
  const role = id === "gpu" ? "digest" : "ingest";
  const label =
    body.label || (id === "gpu" ? "NODE-1 24GB GPU" : "EdgeKit Modalix DevKit");
  const stats = enrichFromSentinel({ ...(body.stats || {}) });
  if (!stats.host) stats.host = id === "edgekit" ? "192.0.2.82" : "node1";
  if (!stats.hostname) stats.hostname = id === "edgekit" ? "modalix" : "node1";
  let staleSentinel = false;
  if (id === "edgekit" && !hasFreshSentinel(stats)) {
    const prev = await sql.query<{ payload: string }>(
      `select payload from ingest_devices where id = 'edgekit'`,
    );
    const carried = carryForwardSentinel(stats, parseStats(prev[0]?.payload || "{}"));
    for (const [k, v] of Object.entries(carried.stats)) stats[k] = v;
    staleSentinel = carried.stale;
  }
  const freshW = postedWatts(body.stats);
  const watts = freshW > 0 ? freshW : exposedPowerW(id, stats);
  if (watts > 0) stats.powerW = watts;
  const payload = JSON.stringify(stats);
  await sql.query(
    `insert into ingest_devices (id, label, role, payload, seen_at)
     values ($1, $2, $3, $4, now())
     on conflict (id) do update set label = excluded.label, payload = excluded.payload, seen_at = now()`,
    [id, label, role, payload],
  );
  if (freshW > 0) {
    const util = Number(stats.utilPct ?? 0) || 0;
    const mem = Number(stats.memUsedMb ?? 0) || 0;
    try {
      await sql.query(
        `insert into ingest_samples (device_id, util_pct, mem_used_mb, power_w, seen_at)
         values ($1, $2, $3, $4, now())`,
        [id, util, mem, freshW],
      );
      await clearWriterFault("ingest_samples");
    } catch (err) {
      // A failed sample must not fail the device POST. The error stays on Diagnostics.
      await noteWriterFault("ingest_samples", err);
    }
  }
  try {
    const { recordTelemetry } = await import("@/lib/telemetry");
    await recordTelemetry(sql, id, freshW, stats, { staleSentinel });
    await clearWriterFault("telemetry");
  } catch (err) {
    await noteWriterFault("telemetry", err);
  }
  if (body.kind === "ocr" && body.documentId) {
    await sql.query(
      `update documents
       set status = 'ocr', ocr_text = $1, ingest_device = 'edgekit', updated_at = now()
       where id = $2`,
      [body.text ?? "", body.documentId],
    );
  }
  if (body.kind === "digest" && body.documentId) {
    const prior = await sql.query<{ facts: string }>(`select facts from documents where id = $1`, [body.documentId]);
    const kept = parseFacts(prior[0]?.facts || "");
    const incoming = body.facts && typeof body.facts === "object" ? body.facts : {};
    const facts = { ...kept, ...incoming, jobNumber: String((incoming as { jobNumber?: string }).jobNumber || kept.jobNumber || "") };
    await sql.query(
      `update documents
       set status = 'extracted', facts = $1, digest_device = 'gpu',
           scope = coalesce($2, scope), updated_at = now()
       where id = $3`,
      [JSON.stringify(facts), body.scope ?? null, body.documentId],
    );
  }
  return { ok: true };
}

export async function listDevices(userId?: string): Promise<IngestDevice[]> {
  await ensureIngest();
  const sql = await getSql();
  const rows = await sql.query<{
    id: string;
    label: string;
    role: string;
    payload: string;
    seen_at: string | Date | null;
  }>(`select id, label, role, payload, seen_at from ingest_devices where id in ('gpu', 'edgekit') order by role desc, id`);
  const queued = await sql.query<{ kind: string; n: number }>(
    `select coalesce(kind,'expense') as kind, count(*)::int as n from documents where status in ('queued','ocr','extracted') group by 1`,
  );
  let samples: { device_id: string; util_pct: number; power_w: number }[] = [];
  let samplesReadOk = false;
  try {
    samples = await sql.query<{ device_id: string; util_pct: number; power_w: number }>(
      // Latest 120 samples per device through the (device_id, seen_at) index. The old
      // row_number() over the whole table scanned every sample and hit the statement timeout.
      `select s.device_id, s.util_pct, coalesce(s.power_w, 0) as power_w
         from (select id as device_id from ingest_devices where id in ('gpu', 'edgekit')) d
         cross join lateral (
           select device_id, util_pct, power_w, seen_at
             from ingest_samples x
            where x.device_id = d.device_id
            order by seen_at desc
            limit 120
         ) s
        order by s.device_id, s.seen_at`,
    );
    samplesReadOk = true;
  } catch (err) {
    await noteWriterFault("ingest_samples_read", err);
    samples = [];
  }
  if (samplesReadOk) await clearWriterFault("ingest_samples_read");
  const unit = userId ? await tempUnitFor(userId) : "F";
  const seriesBy = new Map<string, number[]>();
  for (const s of samples) {
    const cur = seriesBy.get(s.device_id) ?? [];
    if ((Number(s.power_w) || 0) > 0) cur.push(Number(s.power_w));
    seriesBy.set(s.device_id, cur);
  }
  const expenseQ = queued.filter((r) => r.kind === "expense" || r.kind === "account").reduce((a, r) => a + r.n, 0);
  const bidQ = queued.find((r) => r.kind === "bid")?.n ?? 0;
  return rows.map((r) => {
    const seenAt = seenIso(r.seen_at);
    const age = ageSec(seenAt);
    const live = accelLive(age);
    const id = r.id === "gpu" ? "gpu" : "edgekit";
    const queue = id === "gpu" ? bidQ + expenseQ : 0;
    const stats = enrichFromSentinel(parseStats(r.payload));
    const watts = exposedPowerW(id, stats);
    if (watts > 0) stats.powerW = watts;
    return {
      id,
      label: r.label,
      role: r.role === "digest" ? "digest" : "ingest",
      live,
      ageSec: age,
      seenAt,
      note: id === "edgekit" ? edgekitPulseNote(stats, live, age, unit) : gpuPulseNote(stats, live, age, unit, seenAt),
      queue,
      stats,
      series: seriesBy.get(id) ?? [],
    };
  });
}

type DocRow = {
  id: number;
  scope: string;
  kind: string;
  status: string;
  filename: string;
  project_id: number | null;
  job_number: string | null;
  job_name: string | null;
  employee_id: number | null;
  person_name: string | null;
  ocr_text: string;
  facts: string;
  ingest_device: string;
  digest_device: string;
  created_at: string;
  updated_at: string;
  industry_id: number | null;
  score_card_id: number | null;
  queue_ahead?: number | string | null;
  read_errors?: number | string | null;
};

function mapDoc(r: DocRow, scoreLines: { name: string; score: number }[] = []): ShopDocument {
  const facts = parseFacts(r.facts);
  const kind: DocKind = r.kind === "bid" ? "bid" : r.kind === "account" ? "account" : "expense";
  return {
    id: r.id,
    kind,
    scope: r.scope === "person" ? "person" : "job",
    status: (DOC_STATUSES as readonly string[]).includes(r.status) ? (r.status as DocStatus) : "queued",
    filename: r.filename,
    projectId: r.project_id,
    jobNumber: r.job_number || facts.jobNumber || "",
    jobName: r.job_name || "",
    employeeId: r.employee_id,
    personName: r.person_name || facts.personName || "",
    ocrText: r.ocr_text || "",
    facts,
    ingestDevice: r.ingest_device,
    digestDevice: r.digest_device,
    createdAt: isoStamp(r.created_at),
    updatedAt: isoStamp(r.updated_at || r.created_at),
    industryId: r.industry_id,
    scoreCardId: r.score_card_id,
    scoreLines,
    ...(r.queue_ahead !== undefined
      ? { queueAhead: r.queue_ahead === null ? null : Number(r.queue_ahead) || 0 }
      : {}),
    ...(r.read_errors !== undefined ? { readErrors: Number(r.read_errors) || 0 } : {}),
  };
}

async function pagesFromPdf(buf: Buffer): Promise<string[]> {
  const { extractText } = await import("unpdf");
  const extracted = await extractText(new Uint8Array(buf), { mergePages: false });
  const rows = Array.isArray(extracted.text) ? extracted.text : [extracted.text];
  return clipPages(rows);
}

function clipPages(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  let total = 0;
  for (const row of rows) {
    if (out.length >= 250) break;
    const text = String(row).replace(/\u0000/g, "").trim().slice(0, 20000);
    if (!text) continue;
    if (total + text.length > 1_500_000) {
      out.push("[truncated]");
      break;
    }
    out.push(text);
    total += text.length;
  }
  return out;
}

function isoStamp(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const s = String(v || "");
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

export async function enqueueDocument(opts: {
  userId: string;
  kind: DocKind;
  projectId: number | null;
  attachmentId?: number | null;
  filename: string;
  industryId?: number | null;
  scoreCardId?: number | null;
  storageKey?: string | null;
  fileData?: Buffer | null;
  shopId?: string;
  volumeId?: number | null;
  volumeKey?: string | null;
  fileSha256?: string | null;
}): Promise<number> {
  await ensureIngest();
  const sql = await getSql();
  const scope = opts.kind === "account" ? "person" : "job";
  const shopId = (opts.shopId || "").trim() || (await shopIdFor(opts.userId));
  if (!shopId.trim()) throw new Error("A document needs a shop.");
  const rows = await sql.query<{ id: number }>(
    `insert into documents
       (user_id, shop_id, scope, kind, project_id, attachment_id, filename, status, industry_id, score_card_id, storage_key, file_data, volume_id, volume_key, file_sha256)
     values ($1, $2, $3, $4, $5, $6, $7, 'queued', $8, $9, $10, $11, $12, $13, $14)
     returning id`,
    [
      opts.userId,
      shopId,
      scope,
      opts.kind,
      opts.projectId,
      opts.attachmentId ?? null,
      opts.filename,
      opts.industryId ?? null,
      opts.scoreCardId ?? null,
      opts.storageKey ?? null,
      opts.fileData ?? null,
      opts.volumeId ?? null,
      opts.volumeKey ?? null,
      opts.fileSha256 ?? null,
    ],
  );
  return rows[0]?.id ?? 0;
}

async function writeReceiptDisk(key: string, buf: Buffer) {
  // Disk copy next to the Postgres bytes. CROK_ATTACH_DIR (or CROK_DATA_DIR/files)
  // is writable under the hardened service. A read-only filesystem is ignored.
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = attachmentDir();
    await mkdir(root, { recursive: true });
    await writeFile(join(root, key), buf);
  } catch {
    /* read-only — Postgres file_data is the record */
  }
}

/** Stored bytes of a scanned document (Postgres first, then disk). Callers check access first. */
export async function loadDocumentFile(id: number): Promise<{ filename: string; buf: Buffer } | null> {
  await ensureIngest();
  const sql = await getSql();
  const rows = await sql.query<{ filename: string; file_data: unknown; storage_key: string | null }>(
    `select filename, file_data, storage_key from documents where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  const buf = await documentBytes(sql, id, row);
  return buf ? { filename: row.filename, buf } : null;
}

async function readReceiptDisk(key: string): Promise<Buffer | null> {
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const roots = [
      attachmentDir(),
      "/tmp/crok-attachments",
      join(process.cwd(), "data", "attachments"),
    ];
    for (const root of roots) {
      try {
        return await readFile(join(root, key));
      } catch {
        /* try next */
      }
    }
    return null;
  } catch {
    return null;
  }
}

function chunkBytes(data: unknown): Buffer | null {
  if (typeof data === "string" && data.startsWith("\\x")) {
    return Buffer.from(data.slice(2), "hex");
  }
  return asBuffer(data);
}

export function fileType(name: string): string {
  return contentTypeForName(name);
}

async function documentBytes(
  sql: Sql,
  id: number,
  row: { file_data?: unknown; storage_key?: string | null; volume_id?: number | null; volume_key?: string | null; shop_id?: string | null; kind?: string | null },
): Promise<Buffer | null> {
  let volumeId = row.volume_id ?? null;
  let volumeKey = row.volume_key ?? null;
  let shopId = (row.shop_id || "").trim();
  let kind = row.kind ?? null;
  if (!volumeKey) {
    try {
      const extra = await sql.query<{ volume_id: number | null; volume_key: string | null; shop_id: string | null; kind: string | null }>(
        `select volume_id, volume_key, shop_id, kind from documents where id = $1`,
        [id],
      );
      volumeId = extra[0]?.volume_id ?? null;
      volumeKey = extra[0]?.volume_key ?? null;
      shopId = shopId || (extra[0]?.shop_id || "").trim();
      kind = kind || extra[0]?.kind || null;
    } catch {
      /* a schema from before module volumes still has the inline bytes */
    }
  }
  if (volumeKey && volumeId && shopId) {
    return getModuleFile(sql, {
      moduleId: moduleForDocument(kind),
      volumeId: Number(volumeId),
      shopId,
      callerShopId: shopId,
      id: volumeKey,
    });
  }
  let buf = asBuffer(row.file_data);
  if (!buf && row.storage_key) buf = await readReceiptDisk(row.storage_key);
  return buf;
}

function asBuffer(data: unknown): Buffer | null {
  if (!data) return null;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (typeof data === "string") {
    if (data.startsWith("\\x")) return Buffer.from(data.slice(2), "hex");
    try {
      return Buffer.from(data, "base64");
    } catch {
      return null;
    }
  }
  if (typeof data === "object" && data && Array.isArray((data as { data?: unknown }).data)) {
    return Buffer.from((data as { data: number[] }).data);
  }
  return null;
}

/** Field job number (2026-000042) when this estimate is tied to one; otherwise the estimate number. */
const FIELD_JOB_NUMBER = `coalesce((select f.number from field_jobs f where f.source_project_id = p.id or (coalesce(f.source_ref, '') <> '' and f.source_ref = p.number) order by f.id desc limit 1), p.number)`;

const DOC_SELECT = `d.id, d.scope, coalesce(d.kind,'expense') as kind, d.status, d.filename, d.project_id,
              ${FIELD_JOB_NUMBER} as job_number, p.name as job_name,
              d.employee_id, coalesce(e.name, '') as person_name,
              d.ocr_text, d.facts, d.ingest_device, d.digest_device, d.created_at, d.updated_at,
              d.industry_id, d.score_card_id`;

export const listDocuments = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ kind: z.enum(DOC_KINDS).optional(), scope: z.enum(DOC_SCOPES).optional() }).parse(input ?? {}),
  )
  .handler(async ({ context, data }): Promise<ShopDocument[]> => {
    if (!data.kind || data.kind === "expense") await requireModuleRead(context.userId, "expense", "Expense");
    await ensureIngest();
    const sql = await getSql();
    // queue_ahead matches the claim: shop receipts, then demo receipts, each oldest first.
    const rows = await sql.query<DocRow>(
      `select ${DOC_SELECT},
              coalesce(d.read_errors, 0) as read_errors,
              case when d.status = 'queued' and coalesce(d.kind,'expense') = 'expense' then (
                ${receiptQueueAheadSql()}
              ) end as queue_ahead
       from documents d
       left join projects p on p.id = d.project_id
       left join employees e on e.id = d.employee_id
       where d.user_id = $1
         and ($2::text is null or coalesce(d.kind,'expense') = $2)
         and ($3::text is null or d.scope = $3)
       order by d.id desc
       limit 200`,
      [context.userId, data.kind ?? null, data.scope ?? null],
    );
    const bidIds = rows.filter((r) => r.kind === "bid").map((r) => Number(r.id)).filter((n) => Number.isInteger(n));
    const linesByDoc = new Map<number, { name: string; score: number; sort: number }[]>();
    if (bidIds.length) {
      try {
        const scored = await sql.query<{ document_id: number; name: string; score: number; sort_order: number }>(
          `select r.document_id, l.name, s.score, l.sort_order
           from bid_reviews r
           join bid_review_scores s on s.review_id = r.id
           join score_card_lines l on l.id = s.line_id
           where r.document_id in (${bidIds.join(",")})
             and r.id = (
               select max(r2.id) from bid_reviews r2 where r2.document_id = r.document_id
             )
           order by r.document_id, l.sort_order, l.id`,
        );
        for (const line of scored) {
          const bucket = linesByDoc.get(line.document_id) ?? [];
          bucket.push({ name: line.name, score: Number(line.score) || 0, sort: Number(line.sort_order) || 0 });
          linesByDoc.set(line.document_id, bucket);
        }
      } catch {
        // Score tables are created with the score cards. The bid list still loads.
      }
    }
    return rows.map((r) =>
      mapDoc(
        r,
        (linesByDoc.get(r.id) ?? []).map((line) => ({ name: line.name, score: line.score })),
      ),
    );
  });

export const readBidPages = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }): Promise<{ pages: string[]; note: string }> => {
    await ensureIngest();
    const access = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const got = await readBidScanFor(
      (text, params) => sql.query(text, params),
      { role: access.role, isOwner: access.isOwner, isDeveloper: access.isDeveloper, shopId },
      data.id,
    );
    if (!got.tryFile) return { pages: got.pages, note: got.note };
    const files = await sql.query<{ filename: string; file_data: unknown; storage_key: string | null }>(
      `select filename, file_data, storage_key
       from documents where id = $1 and shop_id = $2 and kind = 'bid'`,
      [data.id, shopId],
    );
    const file = files[0];
    const buf = file ? await documentBytes(sql, data.id, file) : null;
    if (!buf) return { pages: [], note: "The file is not stored on this scan." };
    const pages = await pagesFromPdf(buf);
    if (!pages.length) return { pages: [], note: "This PDF has no text layer to dump." };
    await sql.query(`update documents set page_text = $1 where id = $2 and shop_id = $3 and kind = 'bid'`, [
      JSON.stringify(pages),
      data.id,
      shopId,
    ]);
    return { pages, note: "" };
  });

export const listExpenses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ExpenseItem[]> => {
    await requireModuleRead(context.userId, "expense", "Expense");
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<{
      id: number;
      project_id: number;
      job_number: string;
      job_name: string;
      vendor: string;
      amount: number;
      spent_on: string | null;
      cost_code: string;
      notes: string;
      document_id: number | null;
      filename: string | null;
      scan: string | null;
      personal: boolean;
    }>(
      `select x.id, x.project_id, ${FIELD_JOB_NUMBER} as job_number, p.name as job_name,
              x.vendor, x.amount, x.spent_on, x.cost_code, x.notes, x.document_id,
              d.filename, d.ocr_text as scan,
              coalesce(s.kind, '') = 'personal' as personal
       from expense_items x
       join projects p on p.id = x.project_id
       left join documents d on d.id = x.document_id
       left join acct_payment_sources s on s.id = x.payment_source_id
       where x.user_id = $1
       order by x.id desc
       limit 200`,
      [context.userId],
    );
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      jobNumber: r.job_number,
      jobName: r.job_name,
      vendor: r.vendor,
      amount: Number(r.amount) || 0,
      spentOn: r.spent_on ? String(r.spent_on).slice(0, 10) : "",
      costCode: r.cost_code,
      notes: r.notes,
      documentId: r.document_id,
      filename: r.filename || "",
      scan: r.scan || "",
      personal: Boolean(r.personal),
    }));
  });

export const listAccountItems = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<AccountItem[]> => {
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<{
      id: number;
      employee_id: number | null;
      person_name: string;
      category: string;
      amount: number;
      spent_on: string | null;
      notes: string;
      document_id: number | null;
    }>(
      `select id, employee_id, person_name, category, amount, spent_on, notes, document_id
       from account_items
       where user_id = $1
       order by id desc
       limit 200`,
      [context.userId],
    );
    return rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      personName: r.person_name,
      category: r.category,
      amount: Number(r.amount) || 0,
      spentOn: r.spent_on ? String(r.spent_on).slice(0, 10) : "",
      notes: r.notes,
      documentId: r.document_id,
    }));
  });

function labeledTotal(text: string): number {
  return readReceiptSlip(text).amount;
}

export const postDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number(),
        category: z.string().trim().max(40).optional(),
        vendor: z.string().trim().max(200).optional(),
        amount: z.number().positive().max(1_000_000).optional(),
        /** Calendar date from the receipt. Accept sends the suggested value; the person can change it. */
        spentOn: z.string().trim().max(40).optional(),
        costCodeId: z.number().int().positive().optional(),
        materialId: z.number().int().positive().optional(),
        /** Employee paid with their own card. Sent with Accept; not a separate save. */
        personal: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<DocRow>(
      `select ${DOC_SELECT}
       from documents d
       left join projects p on p.id = d.project_id
       left join employees e on e.id = d.employee_id
       where d.id = $1 and d.user_id = $2
       limit 1`,
      [data.id, context.userId],
    );
    const doc = rows[0] ? mapDoc(rows[0]) : null;
    if (!doc) throw new Error("Document not found");
    if (doc.kind === "bid") throw new Error("Bid packets score on the score card — they are not expenses");
    const expenseEditor = doc.kind === "expense" || doc.scope === "job" ? await requireModuleEdit(context.userId, "expense", "Expense") : null;
    const category = (data.category || doc.facts.costCode || "").trim();
    if (doc.scope === "job" && !CHARGE_CATEGORIES.includes(category as (typeof CHARGE_CATEGORIES)[number])) {
      throw new Error("Pick a charge category");
    }
    let amount = Number(data.amount) || Number(doc.facts.amount) || 0;
    // A conflicting read leaves the total blank. Do not fill it from the misread line.
    if (!(amount > 0) && !receiptTotalBlocked(doc.facts)) amount = labeledTotal(doc.ocrText || "");
    const slip = readReceiptSlip(doc.ocrText || "");
    // A date the person edited wins, including clearing it. Otherwise keep the read, then the slip.
    const spentOn =
      data.spentOn !== undefined
        ? toIsoDate(data.spentOn) || null
        : toIsoDate(doc.facts.spentOn || "") || slip.spentOn || null;
    if (!(amount > 0)) throw new Error("Enter the total on the receipt");
    // Never fill the vendor from a line off the slip ("sold to job 26-7164"). A flagged or bad machine vendor
    // needs a person to pick one; only an explicit pick or a vendor that passes the rules is posted.
    const picked = (data.vendor || "").trim();
    const needsPick = doc.scope === "job" && vendorNeedsPick(doc.facts, doc.ocrText || "");
    const vendor = (picked || (needsPick ? "" : (doc.facts.vendor || "").trim())).slice(0, 200);
    if (doc.scope === "job" && !vendor) {
      throw new Error("Pick the vendor. It could not be read off the receipt.");
    }
    const scan = (doc.ocrText || "").trim();
    const note = vendor || doc.filename;
    const receiptShop = await shopIdFor(context.userId);
    const receiptsWait = await approvalsOn((text, params) => sql.query(text, params), receiptShop);
    let paySource: number | null = null;
    if (data.personal) {
      const sources = await sql.query<{ id: number }>(
        `select id from acct_payment_sources where shop_id = $1 and kind = 'personal' and active order by sort_order, id limit 1`,
        [receiptShop],
      ).catch(() => [] as { id: number }[]);
      if (!sources[0]) throw new Error("Personal card isn't set up on this shop yet. Ask accounting to add one, then accept again.");
      paySource = Number(sources[0].id);
    }
    const releaseReceipt = async (table: "expense_items" | "account_items", id: number, posted: { expenseId?: number; accountItemId?: number }) => {
      if (receiptsWait) return;
      await sql.query(`update ${table} set approval_status = $2 where id = $1 and approval_status = 'pending'`, [id, receiptApprovalStatus(false)]);
      const { onReceiptApproved: postReceiptToLedger } = await import("@/lib/approval-effects");
      await postReceiptToLedger(context.userId, posted);
    };
    if (doc.scope === "job") {
      let projectId = doc.projectId;
      if (!projectId && doc.jobNumber) {
        const found = await findChargeProject(context.userId, doc.jobNumber);
        projectId = found?.id || 0;
      }
      if (!projectId && doc.jobNumber) {
        const owner = context.userId;
        const made = await sql.query<{ id: number }>(
          `insert into projects (user_id, year, seq, number, name, client, description, overhead_pct, profit_pct, tax_pct, tax_exempt, status)
           values ($1, 2026, 0, $2, $2, '', '', 0, 0, 0, false, 'job')
           on conflict (user_id, number) do update set number = excluded.number
           returning id`,
          [owner, doc.jobNumber],
        );
        projectId = Number(made[0]?.id || 0);
      }
      if (!projectId) throw new Error("Tie this document to a job first");
      doc.projectId = projectId;
      const already = await sql.query<{ id: number }>(
        `select id from expense_items where user_id = $1 and document_id = $2 limit 1`,
        [context.userId, doc.id],
      );
      if (!already[0]) {
        // Once job material is live (0046), a job receipt needs a real cost code (not TBD) on its job
        // and may point at one of the job's material lines.
        const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as unknown as import("@/lib/approvals-settings").Query;
        const { materialsReady } = await import("@/lib/job-materials");
        let coding: { costCodeId: number; materialId: number | null } | null = null;
        if (await materialsReady(q)) {
          const [{ assertReceiptCoding }, { shopIdFor }] = await Promise.all([import("@/lib/job-materials-core"), import("@/lib/access")]);
          const me = await shopAccessFor(context.userId);
          const actor = { userId: context.userId, shopId: await shopIdFor(context.userId), role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper };
          try {
            await assertReceiptCoding(q, actor, projectId, data.costCodeId, data.materialId ?? null);
          } catch (err) {
            throw new Error(err instanceof Error ? err.message : "Pick a cost code for this receipt.");
          }
          coding = { costCodeId: data.costCodeId!, materialId: data.materialId ?? null };
        }
        if (!expenseEditor) throw new Error("Document not found");
        const expenseIdMade = await insertExpenseRow(
          expenseEditor,
          (text, params) => sql.query(text, params),
          {
            userId: context.userId,
            projectId: doc.projectId,
            documentId: doc.id,
            vendor,
            amount,
            spentOn,
            costCode: category,
            notes: note,
            paymentSourceId: paySource,
            costCodeId: coding ? coding.costCodeId : null,
            materialId: coding ? coding.materialId : null,
          },
        );
        const made = [{ id: expenseIdMade }];
        // With receipt approval on, the row stays pending and approval posts it.
        // With it off, store approved and post now so it does not sit pending after posting.
        if (made[0]?.id) {
          const expenseId = Number(made[0].id);
          await releaseReceipt("expense_items", expenseId, { expenseId });
          if (receiptsWait) {
            const { fanoutApproval } = await import("@/lib/approval-notify");
            await fanoutApproval({
              shopId: receiptShop,
              kind: "receipt",
              phase: "request",
              title: vendor || doc.filename || "Receipt",
              detail: `${amount.toLocaleString("en-US", { style: "currency", currency: "USD" })} on a job`,
              amount,
              subjectUserId: context.userId,
              id: expenseId,
            });
          }
        }
        const files = await sql.query<{ file_data: unknown; storage_key: string | null }>(
          `select file_data, storage_key from documents where id = $1 and user_id = $2`,
          [doc.id, context.userId],
        );
        const stored = files[0];
        const photo = stored ? await documentBytes(sql, doc.id, stored) : null;
        const { attachToJob } = await import("@/lib/jobs");
        if (photo) {
          await attachToJob(
            context.userId,
            doc.projectId,
            doc.jobNumber,
            doc.filename,
            fileType(doc.filename),
            photo,
          );
        }
        if (scan) {
          const stem = doc.filename.replace(/\.[^.]+$/, "") || "receipt";
          await attachToJob(
            context.userId,
            doc.projectId,
            doc.jobNumber,
            `${stem}.scan.txt`,
            "text/plain",
            Buffer.from(scan, "utf8"),
          );
        }
      }
    } else {
      const made = await sql.query<{ id: number }>(
        `insert into account_items (user_id, employee_id, document_id, person_name, category, amount, spent_on, notes)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
        [
          context.userId,
          doc.employeeId,
          doc.id,
          doc.personName || doc.facts.personName || "",
          doc.facts.category || "reimbursement",
          amount,
          spentOn,
          doc.facts.summary || doc.filename,
        ],
      );
      if (made[0]?.id) {
        const accountItemId = Number(made[0].id);
        await releaseReceipt("account_items", accountItemId, { accountItemId });
        if (receiptsWait) {
          const { fanoutApproval } = await import("@/lib/approval-notify");
          await fanoutApproval({
            shopId: receiptShop,
            kind: "receipt",
            phase: "request",
            title: doc.personName || doc.facts.personName || "Reimbursement",
            detail: `${amount.toLocaleString("en-US", { style: "currency", currency: "USD" })} reimbursement`,
            amount,
            subjectUserId: context.userId,
            id: accountItemId,
          });
        }
      }
    }
    await sql.query(`update documents set status = 'posted', updated_at = now() where id = $1 and user_id = $2`, [
      doc.id,
      context.userId,
    ]);
    const dollars = amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
    const where = doc.scope === "job" ? doc.jobNumber || "a job" : doc.personName || "an account";
    await noteChange(
      context.userId,
      "expense",
      `{who} accepted ${vendor || doc.filename} on ${where} for ${dollars}.`,
    );
    return { ok: true as const };
  });

export const rejectDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureIngest();
    const sql = await getSql();
    const named = await sql.query<{ filename: string; kind: string }>(
      `select filename, coalesce(kind,'expense') as kind from documents where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    if ((named[0]?.kind ?? "expense") !== "account") await requireModuleEdit(context.userId, "expense", "Expense");
    await sql.query(`update documents set status = 'rejected', updated_at = now() where id = $1 and user_id = $2`, [
      data.id,
      context.userId,
    ]);
    await noteChange(
      context.userId,
      "expense",
      `{who} rejected ${named[0]?.filename || "a receipt"}.`,
    );
    return { ok: true as const };
  });

export const getIngestStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await ensureIngest();
    const sql = await getSql();
    const devices = await listDevices(context.userId);
    const counts = await sql.query<{ status: string; n: number }>(
      `select status, count(*)::int as n from documents group by status`,
    );
    let gpuLease = { busy: false, purpose: "" };
    try {
      const view = await readGpuLease((text, params) => sql.query(text, params ?? []));
      gpuLease = { busy: view.busy, purpose: view.busy ? view.purpose : "" };
    } catch (err) {
      if ((err as { code?: string }).code !== "42P01") throw err;
    }
    return {
      devices,
      queue: Object.fromEntries(counts.map((c) => [c.status, c.n])) as Record<string, number>,
      tokenSet: ingestTokenConfigured(),
      gpuLease,
    };
  });

async function findProject(userId: string, ref: string): Promise<{ id: number; number: string } | null> {
  const sql = await getSql();
  let trimmed = ref.trim();
  try {
    trimmed = decodeURIComponent(trimmed).trim();
  } catch {
    /* keep */
  }
  if (!trimmed) return null;
  const byNumber = await sql.query<{ id: number; number: string }>(
    `select id, number from projects where user_id = $1 and number = $2 limit 1`,
    [userId, trimmed],
  );
  if (byNumber[0]) return byNumber[0];
  if (/^\d+$/.test(trimmed)) {
    const byId = await sql.query<{ id: number; number: string }>(
      `select id, number from projects where user_id = $1 and id = $2 limit 1`,
      [userId, Number(trimmed)],
    );
    if (byId[0]) return byId[0];
  }
  return null;
}

const filePayload = z.object({
  ref: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().optional(),
  base64: z.string().min(1),
});

export type EdgeKitQueueJob =
  | { empty: true; mode?: ModalixMode; busyWith?: string }
  | {
      empty: false;
      id: number;
      shopId: string;
      filename: string;
      jobNumber: string;
      image: string;
      contentType: string;
      mode?: ModalixMode;
      /** false when the Modalix only peeked (shadow): status was not changed. */
      claimed?: boolean;
      /** Present when this claim holds the GPU lease. Echo it on the result. */
      claim?: string;
    };

export function receiptMode(): ModalixMode {
  // Receipt photos stay on the 4090. MODALIX_RECEIPTS is not consulted.
  return modalixServesReceipts() ? modalixReceiptMode(process.env.MODALIX_RECEIPTS) : "off";
}

type QueueRow = {
  id: number;
  shop_id: string;
  user_id: string;
  filename: string;
  file_data: unknown;
  storage_key: string | null;
  job_number: string | null;
};

/** Row shop to write, or "not found". An omitted shopId uses the row. A wrong shop does not. */
async function requireDocumentShop(id: number, shopId: string): Promise<string> {
  const sql = await getSql();
  const resolved = await resolveDocumentShop((text, params) => sql.query(text, params ?? []), id, shopId);
  if (!resolved.ok) {
    if (resolved.reason === "mismatch" && resolved.claimedShopId.trim()) {
      await noteAccess(aiShopQuery(resolved.claimedShopId.trim(), "machine:ingest"), {
        shopId: resolved.claimedShopId.trim(),
        userId: "machine:ingest",
        action: "mismatch",
        sourceKind: "queue",
        sourceId: String(id),
        documentIds: [id],
      });
    }
    throw new Error("not found");
  }
  return resolved.shopId;
}

const QUEUE_COLUMNS = `d.id, d.shop_id, d.user_id, d.filename, d.file_data, d.storage_key, p.number as job_number`;

function queueJob(row: QueueRow, buf: Buffer, extra: { mode: ModalixMode; claimed: boolean }): EdgeKitQueueJob {
  const filename = row.filename || "receipt.jpg";
  const contentType = filename.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
  return {
    empty: false,
    id: row.id,
    shopId: row.shop_id,
    filename,
    jobNumber: row.job_number || "",
    image: buf.toString("base64"),
    contentType,
    ...extra,
  };
}

function gpuQuery(sql: Sql): GpuQuery {
  return (text, params) => sql.query(text, params ?? []);
}

async function requeueStale() {
  const sql = await getSql();
  await reclaimStaleGpuWork((text, params) => sql.query(text, params ?? []));
}

/**
 * The 4090 (no device param, or device=gpu). Off/shadow: oldest queued receipt,
 * exactly as before. Live: only receipts the Modalix passed on, PDFs, receipts
 * the Modalix gave up on, or ones queued longer than MODALIX_FALLBACK_SECONDS.
 */
export async function claimEdgeKitQueue(mode: ModalixMode = receiptMode()): Promise<EdgeKitQueueJob> {
  await ensureIngest();
  const sql = await getSql();
  const q = gpuQuery(sql);
  const paused = await labGpuPauseFor(q, "ocr");
  if (paused) return { empty: true, mode, busyWith: paused };
  await requeueStale();
  const lease = await tryAcquireGpuLease(q, {
    holder: GPU_RECEIPT_HOLDER,
    purpose: "receipt OCR",
    jobRef: "receipt:pending",
  });
  if (!lease.ok) return { empty: true, mode, busyWith: lease.busyWith };
  try {
    const claimed = await claimNextReceipt(q, mode === "live");
    if (!claimed) {
      await releaseGpuLease(q, GPU_RECEIPT_HOLDER);
      return { empty: true, mode, busyWith: "" };
    }
    const job = claimed.project_id
      ? await sql.query<{ number: string | null }>(`select number from projects where id = $1`, [claimed.project_id])
      : [];
    const row: QueueRow = {
      id: Number(claimed.id),
      shop_id: claimed.shop_id,
      user_id: claimed.user_id,
      filename: claimed.filename,
      file_data: claimed.file_data,
      storage_key: claimed.storage_key,
      job_number: job[0]?.number ?? null,
    };
    const buf = await documentBytes(sql, Number(row.id ?? 0), row);
    if (!buf) {
      await sql.query(`update documents set status = 'queued', updated_at = now() where id = $1 and shop_id = $2`, [row.id, row.shop_id]);
      await releaseGpuLease(q, GPU_RECEIPT_HOLDER);
      return { empty: true, mode, busyWith: "" };
    }
    const filename = row.filename || "receipt.jpg";
    if (filename.toLowerCase().endsWith(".pdf")) {
      try {
        const got = await readPdfReceipt(buf, row.job_number || "");
        await applyExtractedFacts({ userId: row.user_id, docId: row.id, facts: got.facts, ocr: got.raw, device: "desk" });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not read that PDF";
        await applyExtractedFacts({
          userId: row.user_id,
          docId: row.id,
          facts: {
            vendor: "",
            amount: 0,
            jobNumber: row.job_number || "",
            summary: msg,
            docKind: "receipt",
          },
          ocr: msg,
          device: "desk",
        });
      }
      await releaseGpuLease(q, GPU_RECEIPT_HOLDER);
      return { empty: true, mode, busyWith: "" };
    }
    const claim = await stampGpuClaim(q, row.id, String(claimed.facts || ""));
    await retargetGpuLease(q, GPU_RECEIPT_HOLDER, {
      purpose: "receipt OCR",
      jobRef: `receipt:${row.id}`,
    });
    await noteAccess(aiShopQuery(row.shop_id, "machine:ingest"), {
      shopId: row.shop_id,
      userId: "machine:ingest",
      action: "claim",
      sourceKind: "receipt",
      sourceId: String(row.id),
      documentIds: [row.id],
    });
    const queued = queueJob(row, buf, { mode, claimed: true });
    if (queued.empty) return queued;
    return { ...queued, claim };
  } catch (err) {
    await releaseGpuLease(q, GPU_RECEIPT_HOLDER);
    throw err;
  }
}

/**
 * The Modalix (device=edgekit). Off: nothing. Shadow (or peek=1): the next photo
 * receipt it has not read yet, queued or recently read by the 4090, without
 * changing status. Live: claims the oldest new queued photo receipt.
 */
export async function claimModalixQueue(opts: { mode?: ModalixMode; peek?: boolean } = {}): Promise<EdgeKitQueueJob> {
  // Receipts are not served here, even if a caller still asks for shadow or live.
  const mode = modalixServesReceipts() ? (opts.mode ?? receiptMode()) : "off";
  if (mode === "off") return { empty: true, mode };
  await ensureIngest();
  const sql = await getSql();
  const peek = opts.peek || mode === "shadow";
  if (peek) {
    const rows = await sql.query<QueueRow>(
      `select ${QUEUE_COLUMNS}
       from documents d
       left join projects p on p.id = d.project_id
       where coalesce(d.kind, 'expense') = 'expense'
         and d.status in ('queued', 'ocr', 'extracted', 'posted')
         and d.modalix_state in ('', 'error')
         and d.modalix_tries < ${MODALIX_MAX_TRIES}
         and lower(d.filename) not like '%.pdf'
         and btrim(d.shop_id) <> ''
         and d.created_at > now() - interval '${SHADOW_LOOKBACK_DAYS} days'
       order by d.id
       limit 1`,
    );
    const row = rows[0];
    if (!row) return { empty: true, mode };
    // Count the try up front so a receipt that crashes the reader is not served forever.
    await sql.query(`update documents set modalix_tries = modalix_tries + 1 where id = $1 and shop_id = $2`, [row.id, row.shop_id]);
    const buf = await documentBytes(sql, Number(row.id), row);
    if (!buf) {
      await sql.query(`update documents set modalix_state = 'error' where id = $1 and shop_id = $2`, [row.id, row.shop_id]);
      return { empty: true, mode };
    }
    return queueJob(row, buf, { mode, claimed: false });
  }
  await requeueStale();
  const claimed = await claimNextModalix((text, params) => sql.query(text, params ?? []));
  if (!claimed) return { empty: true, mode };
  const job = claimed.project_id
    ? await sql.query<{ number: string | null }>(`select number from projects where id = $1`, [claimed.project_id])
    : [];
  const row: QueueRow = {
    id: Number(claimed.id),
    shop_id: claimed.shop_id,
    user_id: claimed.user_id,
    filename: claimed.filename,
    file_data: claimed.file_data,
    storage_key: claimed.storage_key,
    job_number: job[0]?.number ?? null,
  };
  const buf = await documentBytes(sql, Number(row.id ?? 0), row);
  if (!buf) {
    await sql.query(
      `update documents set status = 'queued', modalix_state = 'passed', updated_at = now() where id = $1 and shop_id = $2`,
      [row.id, row.shop_id],
    );
    return { empty: true, mode };
  }
  await noteAccess(aiShopQuery(row.shop_id, "machine:ingest"), {
    shopId: row.shop_id,
    userId: "machine:ingest",
    action: "claim",
    sourceKind: "receipt",
    sourceId: String(row.id),
    documentIds: [row.id],
  });
  return queueJob(row, buf, { mode, claimed: true });
}

export async function completeEdgeKitJob(body: {
  id: number;
  shopId?: string;
  facts?: Record<string, unknown>;
  raw?: string;
  error?: string;
  claim?: string;
}): Promise<{ ok: true }> {
  await ensureIngest();
  const sql = await getSql();
  const shopId = await requireDocumentShop(body.id, String(body.shopId || ""));
  const rows = await sql.query<{ id: number; user_id: string; job_number: string | null; read_errors: number }>(
    `select d.id, d.user_id, p.number as job_number, coalesce(d.read_errors, 0) as read_errors
     from documents d
     left join projects p on p.id = d.project_id
     where d.id = $1 and ${matchRowShop("d.shop_id", "$2")}
     limit 1`,
    [body.id, shopId],
  );
  const row = rows[0];
  if (!row) throw new Error("not found");
  await noteAccess(aiShopQuery(shopId, "machine:ingest"), {
    shopId,
    userId: "machine:ingest",
    action: "complete",
    sourceKind: "receipt",
    sourceId: String(row.id),
    documentIds: [Number(row.id)],
  });
  const q = gpuQuery(sql);
  if ((await gpuClaimDecision(q, row.id, body.claim)) === "ignore") return { ok: true };
  const finish = async () => {
    await releaseGpuLease(q, GPU_RECEIPT_HOLDER);
    return { ok: true as const };
  };
  if (body.error) {
    const msg = String(body.error).slice(0, 500);
    if (gpuImageWaitSeconds(msg) != null) {
      // The picture still has the card. Put this receipt back at the front. Do not burn a read.
      await sql.query(
        `update documents
           set status = 'queued', ocr_text = $1, updated_at = now(),
               modalix_state = case when modalix_state = 'claimed' then 'passed' else modalix_state end
         where id = $2`,
        [msg, row.id],
      );
      return finish();
    }
    const errors = Number(row.read_errors || 0) + 1;
    if (errors >= MAX_READ_ERRORS) {
      // Stop the loop: hand it to a person with the error on the card.
      await sql.query(`update documents set read_errors = $1 where id = $2`, [errors, row.id]);
      await applyExtractedFacts({
        userId: row.user_id,
        docId: row.id,
        facts: {
          vendor: "",
          amount: 0,
          jobNumber: row.job_number || "",
          summary: `Could not read after ${errors} tries. Enter it by hand. ${msg}`.slice(0, 500),
          docKind: "receipt",
        },
        ocr: msg,
      });
      return finish();
    }
    await sql.query(
      `update documents
       set status = 'queued', ocr_text = $1, read_errors = $2, updated_at = now()
       where id = $3`,
      [msg, errors, row.id],
    );
    return finish();
  }
  const f = body.facts && typeof body.facts === "object" ? body.facts : {};
  const facts = trustVlmFacts(f, row.job_number || "", body.raw || JSON.stringify(f));
  await applyExtractedFacts({
    userId: row.user_id,
    docId: row.id,
    facts,
    ocr: body.raw || JSON.stringify(f),
  });
  return finish();
}

export type ModalixReadBody = {
  id: number;
  shopId?: string;
  facts?: Record<string, unknown>;
  raw?: string;
  error?: string;
  confidence?: number;
  pass?: boolean;
  why?: string[];
  ms?: number;
  version?: string;
};

/**
 * Store a Modalix read beside the row. It is not the receipt result.
 * A row the Modalix already claimed goes back on the queue for the 4090.
 */
export async function completeModalixRead(
  body: ModalixReadBody,
  mode: ModalixMode = receiptMode(),
): Promise<{ ok: true; decision: "shadow" | "kept" | "passed" }> {
  await ensureIngest();
  const sql = await getSql();
  const shopId = await requireDocumentShop(body.id, String(body.shopId || ""));
  const rows = await sql.query<{
    id: number;
    user_id: string;
    status: string;
    modalix_state: string;
    job_number: string | null;
    kind: string;
  }>(
    `select d.id, d.user_id, d.status, d.modalix_state, p.number as job_number, coalesce(d.kind, 'expense') as kind
     from documents d
     left join projects p on p.id = d.project_id
     where d.id = $1 and ${matchRowShop("d.shop_id", "$2")}
     limit 1`,
    [body.id, shopId],
  );
  const row = rows[0];
  if (!row || row.kind !== "expense") throw new Error("not found");
  await noteAccess(aiShopQuery(shopId, "machine:ingest"), {
    shopId,
    userId: "machine:ingest",
    action: "complete",
    sourceKind: "receipt",
    sourceId: String(row.id),
    documentIds: [Number(row.id)],
  });
  const raw = String(body.raw || "").slice(0, 4000);
  const facts = normalizeModalixFacts(body.facts);
  const gate = gateModalixRead(facts, raw);
  const workerPass = body.pass !== false && !body.error;
  const pass = workerPass && gate.pass;
  const read = {
    at: new Date().toISOString(),
    mode,
    error: body.error ? String(body.error).slice(0, 400) : "",
    facts,
    confidence: Number.isFinite(Number(body.confidence)) ? Number(body.confidence) : null,
    pass,
    why: [...(Array.isArray(body.why) ? body.why.map(String) : []), ...gate.why.map((w) => `server: ${w}`)].slice(0, 12),
    ms: Number.isFinite(Number(body.ms)) ? Math.round(Number(body.ms)) : null,
    version: String(body.version || "").slice(0, 40),
    raw,
  };
  const stored = JSON.stringify(read);
  const release = row.modalix_state === "claimed" && row.status === "ocr";
  if (release) {
    await sql.query(
      `update documents
         set modalix_read = $1, modalix_state = 'passed', status = 'queued', updated_at = now()
       where id = $2`,
      [stored, row.id],
    );
    return { ok: true, decision: "passed" };
  }
  await sql.query(`update documents set modalix_read = $1, modalix_state = $2 where id = $3`, [
    stored,
    body.error ? "error" : "read",
    row.id,
  ]);
  return { ok: true, decision: "shadow" };
}

export type ModalixShadowRow = {
  id: number;
  filename: string;
  createdAt: string;
  status: string;
  device: string;
  gpu: { vendor: string; amount: number; spentOn: string };
  modalix: {
    vendor: string;
    total: number | null;
    subtotal: number | null;
    tax: number | null;
    date: string;
    pay: string;
    pass: boolean;
    confidence: number | null;
    ms: number | null;
    why: string[];
    error: string;
  };
  agree: { amount: boolean | null; date: boolean | null; vendor: boolean | null };
};

/** Modalix vs the stored result, newest first. IT/owner only. */
export const listModalixReads = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ mode: ModalixMode; rows: ModalixShadowRow[] }> => {
    await ensureIngest();
    const access = await shopAccessFor(context.userId);
    assertModalixReads(access);
    const sql = await getSql();
    const rows = await sql.query<{
      id: number;
      filename: string;
      created_at: string | Date;
      status: string;
      ingest_device: string;
      facts: string;
      modalix_read: string;
    }>(
      `select id, filename, created_at, status, ingest_device, facts, modalix_read
       from documents
       where coalesce(kind, 'expense') = 'expense' and modalix_read <> ''
       order by id desc
       limit 50`,
    );
    return {
      mode: receiptMode(),
      rows: rows.map((r) => {
        const kept = parseFacts(r.facts);
        let read: Record<string, unknown> = {};
        try {
          read = JSON.parse(r.modalix_read || "{}") as Record<string, unknown>;
        } catch {
          read = {};
        }
        const m = normalizeModalixFacts(read.facts);
        const gpu = { vendor: kept.vendor || "", amount: Number(kept.amount) || 0, spentOn: kept.spentOn || "" };
        return {
          id: Number(r.id),
          filename: r.filename,
          createdAt: new Date(r.created_at).toISOString(),
          status: r.status,
          device: r.ingest_device || "",
          gpu,
          modalix: {
            vendor: m.vendor,
            total: m.total,
            subtotal: m.subtotal,
            tax: m.tax,
            date: m.date,
            pay: m.pay,
            pass: Boolean(read.pass),
            confidence: typeof read.confidence === "number" ? read.confidence : null,
            ms: typeof read.ms === "number" ? read.ms : null,
            why: Array.isArray(read.why) ? read.why.map(String) : [],
            error: String(read.error || ""),
          },
          agree: compareReads(gpu, m),
        };
      }),
    };
  });

export type GpuBidJob =
  | { empty: true; busyWith?: string }
  | {
      empty: false;
      id: number;
      shopId: string;
      filename: string;
      bidName: string;
      client: string;
      industry: string;
      card: string;
      lines: { id: number; name: string; weight: number; notes: string }[];
      bytes: number;
      file: string;
      /** Echo this on progress and on the score. A stale worker is ignored. */
      claim: string;
    };

export async function claimGpuQueue(): Promise<GpuBidJob> {
  await ensureIngest();
  const sql = await getSql();
  const q = gpuQuery(sql);
  const claimed = await claimBidDocument(q);
  if (claimed.empty) return { empty: true, busyWith: claimed.busyWith };
  const lines = claimed.scoreCardId
    ? await sql.query<{ id: number; name: string; weight: number; notes: string }>(
        `select id, name, weight, notes from score_card_lines where card_id = $1 order by sort_order, id`,
        [claimed.scoreCardId],
      )
    : [];
  const industry = claimed.industryId
    ? (await sql.query<{ name: string }>(`select name from industry_types where id = $1`, [claimed.industryId]))[0]?.name || ""
    : "";
  const card = claimed.scoreCardId
    ? (await sql.query<{ name: string }>(`select name from score_cards where id = $1`, [claimed.scoreCardId]))[0]?.name || ""
    : "";
  const buf = await documentBytes(sql, claimed.id, {
    file_data: claimed.fileData,
    storage_key: claimed.storageKey,
  });
  const facts = parseFacts(claimed.facts || "");
  const bytes = buf?.length ?? 0;
  const file = buf && bytes > 0 && bytes <= 3_000_000 ? buf.toString("base64") : "";
  await noteAccess(aiShopQuery(claimed.shopId, "machine:ingest"), {
    shopId: claimed.shopId,
    userId: "machine:ingest",
    action: "claim",
    sourceKind: "bid",
    sourceId: String(claimed.id),
    documentIds: [claimed.id],
  });
  return {
    empty: false,
    id: claimed.id,
    shopId: claimed.shopId,
    filename: claimed.filename,
    bidName: facts.bidName || claimed.filename,
    client: facts.client || "",
    industry,
    card,
    lines: lines.map((line) => ({
      id: Number(line.id),
      name: line.name,
      weight: Number(line.weight) || 0,
      notes: line.notes || "",
    })),
    bytes,
    file,
    claim: claimed.claim,
  };
}

export async function readGpuBidFile(id: number, shopId: string): Promise<{ filename: string; buf: Buffer } | null> {
  await ensureIngest();
  const sql = await getSql();
  const rowShop = await requireDocumentShop(id, shopId);
  const rows = await sql.query<{ filename: string; file_data: unknown; storage_key: string | null }>(
    `select filename, file_data, storage_key from documents where id = $1 and ${matchRowShop("shop_id", "$2")} and kind = 'bid' limit 1`,
    [id, rowShop],
  );
  const row = rows[0];
  if (!row) return null;
  const buf = await documentBytes(sql, id, row);
  if (!buf) return null;
  return { filename: row.filename, buf };
}

export async function markGpuProgress(
  id: number,
  shopId: string,
  pct: number,
  stage: string,
  claim?: string,
): Promise<{ ok: true }> {
  await ensureIngest();
  const sql = await getSql();
  const q = gpuQuery(sql);
  const rowShop = await requireDocumentShop(id, shopId);
  if ((await gpuClaimDecision(q, id, claim)) === "ignore") return { ok: true };
  const n = Math.max(1, Math.min(99, Math.round(Number(pct) || 0)));
  const label = String(stage || "working").replace(/[\r\n:]/g, " ").slice(0, 80);
  await sql.query(
    `update documents
     set status = 'ocr', ocr_text = $1, digest_device = 'gpu', updated_at = now()
     where id = $2 and ${matchRowShop("shop_id", "$3")} and kind = 'bid' and status in ('queued', 'ocr')`,
    [`progress:${n}:${label}`, id, rowShop],
  );
  await heartbeatGpuLease(q, GPU_BID_HOLDER);
  return { ok: true };
}

export async function completeGpuJob(body: {
  id: number;
  shopId?: string;
  scores?: { lineId?: number; name?: string; score?: number; notes?: string }[];
  summary?: string;
  matched?: string[];
  gaps?: string[];
  pages?: string[];
  error?: string;
  claim?: string;
}): Promise<{ ok: true }> {
  await ensureIngest();
  const sql = await getSql();
  const q = gpuQuery(sql);
  const shopId = await requireDocumentShop(body.id, String(body.shopId || ""));
  const rows = await sql.query<{
    id: number;
    user_id: string;
    facts: string;
    score_card_id: number | null;
    project_id: number | null;
    filename: string;
  }>(
    `select id, user_id, facts, score_card_id, project_id, filename
     from documents where id = $1 and ${matchRowShop("shop_id", "$2")} and kind = 'bid' limit 1`,
    [body.id, shopId],
  );
  const doc = rows[0];
  if (!doc) throw new Error("not found");
  await noteAccess(aiShopQuery(shopId, "machine:ingest"), {
    shopId,
    userId: "machine:ingest",
    action: "complete",
    sourceKind: "bid",
    sourceId: String(doc.id),
    documentIds: [Number(doc.id)],
  });
  const result = await applyGpuBidResult(q, doc, body);
  if (result.release) await releaseGpuLease(q, GPU_BID_HOLDER);
  if (result.scored) {
    await noteChange(
      doc.user_id,
      "bid",
      `{who} scored ${result.bidName || doc.filename || "a packet"}.`,
    );
  }
  return { ok: true };
}

function factsFromReceiptText(text: string, jobNumber: string): DocFacts {
  const slip = readReceiptSlip(text);
  const suggested = slip.confidence === "suggested" && slip.amount > 0;
  return {
    vendor: slip.vendor,
    amount: slip.amount,
    spentOn: slip.spentOn,
    ...(slip.pay ? { pay: slip.pay } : {}),
    ...(slip.payLast4 ? { payLast4: slip.payLast4 } : {}),
    jobNumber,
    summary: slip.amount
      ? (suggested ? suggestionHint(slip) : slip.evidence).slice(0, 500)
      : "Text is there, but no total was printed as a dollar amount.",
    docKind: "receipt",
    ...(suggested ? { suggested: true, needsReview: true, reviewReason: TOTAL_SUGGESTED_REASON } : {}),
  };
}

async function readPdfReceipt(buf: Buffer, jobNumber: string): Promise<{ facts: DocFacts; raw: string }> {
  const pages = await pagesFromPdf(buf);
  const raw = pages.join("\n\n").trim();
  if (!raw) {
    throw new Error("This PDF has no text layer. Photo the receipt, or send a PDF that already has text.");
  }
  return { facts: factsFromReceiptText(raw, jobNumber), raw };
}

function trustVlmFacts(f: Record<string, unknown>, jobNumber: string, raw: string): DocFacts {
  return { ...trustReceiptRead(f, raw), jobNumber };
}

async function extractWithEdgeKit(_opts: {
  buf: Buffer;
  filename: string;
  jobNumber: string;
}): Promise<{ facts: DocFacts; raw: string } | null> {
  return null;
}

async function hangLanExpense(facts: DocFacts, jobNumber: string): Promise<void> {
  const token = ingestWorkerToken();
  if (!token) return;
  const url = lanExpenseUrl(process.env);
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        vendor: facts.vendor,
        amount: facts.amount,
        date: facts.spentOn,
        job: jobNumber,
        notes: facts.summary,
        source: "4090",
      }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    /* LAN hang is best-effort from the preview host */
  }
}

/**
 * Safety net for every device (4090, Modalix live, desk PDF): an empty vendor or one that looks like a line
 * item, price, "sold to job", "received X" or a date is stored empty and flagged "vendor unreadable".
 */
function vendorReviewFacts(facts: DocFacts, ocr: string): Partial<DocFacts> {
  const v = reviewVendor(facts.vendor, ocr);
  const reasons = [facts.needsReview ? facts.reviewReason || "" : "", v.needsReview ? v.reviewReason || "" : ""]
    .map((r) => r.trim())
    .filter((r, i, all) => r && all.indexOf(r) === i);
  const needsReview = Boolean(facts.needsReview) || v.needsReview;
  return {
    vendor: v.vendor,
    needsReview: needsReview || undefined,
    reviewReason: needsReview ? reasons.join("; ") || VENDOR_REVIEW_REASON : undefined,
    vendorRejected: v.vendorRejected,
  };
}

async function applyExtractedFacts(opts: {
  userId: string;
  docId: number;
  facts: DocFacts;
  ocr: string;
  device?: string;
}): Promise<void> {
  const sql = await getSql();
  const prior = await sql.query<{ facts: string; scope: string | null; kind: string }>(
    `select facts, scope, coalesce(kind, 'expense') as kind from documents where id = $1 and user_id = $2`,
    [opts.docId, opts.userId],
  );
  const kept = parseFacts(prior[0]?.facts || "");
  const facts: DocFacts = { ...opts.facts, jobNumber: opts.facts.jobNumber || kept.jobNumber || "" };
  if (prior[0] && prior[0].kind === "expense" && (prior[0].scope || "job") === "job") {
    Object.assign(facts, vendorReviewFacts(facts, opts.ocr));
  }
  await sql.query(
    `update documents
     set status = 'extracted', facts = $1, ocr_text = $2, ingest_device = $3, updated_at = now()
     where id = $4 and user_id = $5`,
    [JSON.stringify(facts), opts.ocr.slice(0, 8000), opts.device || "gpu", opts.docId, opts.userId],
  );
}

async function saveExpenseBuffer(userId: string, data: { ref: string; filename: string; buf: Buffer }) {
    await ensureIngest();
    const sql = await getSql();
    const picked = await findChargeProject(userId, data.ref);
    let job = picked;
    if (!job) {
      // Only this shop's field jobs. Match shop_id as well as the shop user list.
      // Owner and admin stay on their shop; only the platform developer bypasses.
      // A number that exists on another shop is refused before the "pick a job" message.
      const { shopScopeFor } = await import("@/lib/job-guard");
      const { resolveExpenseJob } = await import("@/lib/job-shop-actions");
      const { users, shopId, bypass } = await shopScopeFor(userId);
      const field = await sql.query<{ number: string }>(
        `select number from field_jobs where number = $1 and ($2::boolean or user_id = any($3::text[]) or shop_id = $4) limit 1`,
        [data.ref.trim(), Boolean(bypass), users, shopId],
      );
      if (field[0]) job = { id: 0, number: field[0].number };
      else {
        const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("@/lib/accounting-core").Query;
        const foreign = await resolveExpenseJob(q, { users, shopId, bypass }, data.ref);
        if (foreign) job = { id: 0, number: foreign.number };
      }
    }
    if (!job) throw new Error("Pick a job from the list.");
    // The books row may be the estimate (000042-2026). The receipt shows the field job number.
    let shown = job.number;
    try {
      const { shopScopeFor } = await import("@/lib/job-guard");
      const { users, shopId, bypass } = await shopScopeFor(userId);
      const label = await sql.query<{ number: string }>(
        `select number from field_jobs
         where (number = $1 or source_ref = $1 or ($2::int > 0 and source_project_id = $2))
           and ($3::boolean or user_id = any($4::text[]) or shop_id = $5)
         order by id desc limit 1`,
        [data.ref.trim(), job.id || 0, Boolean(bypass), users, shopId],
      );
      if (label[0]?.number) shown = label[0].number;
    } catch {
      /* field_jobs may not exist yet */
    }
    const buf = data.buf;
    if (buf.length > 8 * 1024 * 1024) throw new Error("Receipt is over 8 MB — expenses stay small and fast");
    const filename = data.filename.replace(/[/\\]/g, "").slice(0, 180) || "receipt";
    const { shopScopeFor } = await import("@/lib/job-guard");
    const receiptShop = await shopScopeFor(userId);
    if (!receiptShop.shopId.trim()) throw new Error("A document needs a shop.");
    const put = await putModuleFile(sql, { moduleId: "expense", shopId: receiptShop.shopId, bytes: buf });
    const id = await enqueueDocument({
      userId,
      kind: "expense",
      projectId: job.id || null,
      filename,
      shopId: receiptShop.shopId,
      volumeId: put.volumeId,
      volumeKey: put.id,
      fileSha256: put.sha256,
    });
    await sql.query(
      `update documents set facts = $1 where id = $2 and user_id = $3`,
      [JSON.stringify({ vendor: "", amount: 0, jobNumber: shown, docKind: "receipt" }), id, userId],
    );
    await noteChange(
      userId,
      "expense",
      `{who} added receipt ${filename} to job ${shown}.`,
    );
    if (filename.toLowerCase().endsWith(".pdf")) {
      try {
        const got = await readPdfReceipt(buf, shown);
        await applyExtractedFacts({ userId, docId: id, facts: got.facts, ocr: got.raw, device: "desk" });
        return { ok: true as const, id, jobNumber: shown, extracted: true as const };
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not read that PDF";
        await applyExtractedFacts({
          userId,
          docId: id,
          facts: { vendor: "", amount: 0, jobNumber: shown, summary: msg, docKind: "receipt" },
          ocr: msg,
          device: "desk",
        });
        return { ok: true as const, id, jobNumber: shown, extracted: false as const, error: msg };
      }
    }
    return {
      ok: true as const,
      id,
      jobNumber: shown,
      extracted: false as const,
      queued: true as const,
    };
}

export const addExpenseReceipt = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => filePayload.parse(input))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "expense", "Expense");
    const buf = Buffer.from(data.base64, "base64");
    if (buf.length > 8 * 1024 * 1024) throw new Error("Receipt is over 8 MB — expenses stay small and fast");
    if (buf.length > requestMaxBytes()) {
      throw new Error("That receipt is too big for one request. Large PDFs are sent in pieces.");
    }
    return saveExpenseBuffer(context.userId, { ref: data.ref, filename: data.filename, buf });
  });

export const finishExpenseUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "expense", "Expense");
    const assembled = await readOwnedUpload(context.userId, data.id);
    if (assembled.kind !== "expense") throw new Error("Upload not found");
    const saved = await saveExpenseBuffer(context.userId, {
      ref: assembled.ref,
      filename: assembled.filename,
      buf: assembled.buf,
    });
    await discardUpload(context.userId, data.id);
    return saved;
  });

export const extractDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<{
      id: number;
      filename: string;
      kind: string;
      storage_key: string | null;
      file_data: unknown;
      job_number: string | null;
    }>(
      `select d.id, d.filename, coalesce(d.kind,'expense') as kind, d.storage_key, d.file_data, ${FIELD_JOB_NUMBER} as job_number
       from documents d
       left join projects p on p.id = d.project_id
       where d.id = $1 and d.user_id = $2
       limit 1`,
      [data.id, context.userId],
    );
    const row = rows[0];
    if (!row) throw new Error("Receipt not found");
    if (row.kind === "expense") await requireModuleEdit(context.userId, "expense", "Expense");
    const buf = await documentBytes(sql, row.id, row);
    if (!buf) throw new Error("That receipt has no file stored");
    const jobNumber = row.job_number || "";
    if (row.filename.toLowerCase().endsWith(".pdf")) {
      const got = await readPdfReceipt(buf, jobNumber);
      await applyExtractedFacts({ userId: context.userId, docId: row.id, facts: got.facts, ocr: got.raw, device: "desk" });
      return { ok: true as const, id: row.id, facts: got.facts };
    }
    const got = await extractWithEdgeKit({ buf, filename: row.filename, jobNumber });
    if (!got) {
      await sql.query(
        `update documents set status = 'queued', updated_at = now() where id = $1 and user_id = $2`,
        [row.id, context.userId],
      );
      return { ok: true as const, id: row.id, queued: true as const };
    }
    await applyExtractedFacts({ userId: context.userId, docId: row.id, facts: got.facts, ocr: got.raw });
    if (jobNumber) await hangLanExpense(got.facts, jobNumber);
    return { ok: true as const, id: row.id, facts: got.facts };
  });

export const addBidPacket = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().trim().min(1).max(120),
        client: z.string().trim().max(120).optional(),
        filename: z.string().min(1),
        contentType: z.string().optional(),
        base64: z.string().min(1),
        industryId: z.number().int().positive(),
        scoreCardId: z.number().int().positive(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const buf = Buffer.from(data.base64, "base64");
    return queueBidBuffer({
      userId: context.userId,
      name: data.name,
      client: data.client || "",
      filename: data.filename,
      buf,
      industryId: data.industryId,
      scoreCardId: data.scoreCardId,
    });
  });

const BID_CHUNK = 1_200_000;

async function queueBidBuffer(opts: {
  userId: string;
  name: string;
  client: string;
  filename: string;
  buf: Buffer;
  industryId: number;
  scoreCardId: number;
}) {
  await ensureIngest();
  const sql = await getSql();
  if (opts.buf.length === 0) throw new Error("That file is empty");
  if (opts.buf.length > 24 * 1024 * 1024) throw new Error("Packet is over 24 MB");
  const filename = opts.filename.replace(/[/\\]/g, "").slice(0, 180) || "packet";
  const shopId = await shopIdFor(opts.userId);
  const userIds = await shopUserIds((text, params) => sql.query(text, params), {
    shopId,
    userId: opts.userId,
  });
  await requireShopScoreCard((text, params) => sql.query(text, params), {
    userIds,
    scoreCardId: opts.scoreCardId,
    industryId: opts.industryId,
  });
  const put = await putModuleFile(sql, { moduleId: "estimate", shopId, bytes: opts.buf });
  const id = await enqueueDocument({
    userId: opts.userId,
    kind: "bid",
    projectId: null,
    filename,
    industryId: opts.industryId,
    scoreCardId: opts.scoreCardId,
    shopId,
    volumeId: put.volumeId,
    volumeKey: put.id,
    fileSha256: put.sha256,
  });
  const client = opts.client.trim();
  const facts = {
    bidName: opts.name.trim(),
    client: client || null,
    docKind: "bid-packet" as const,
  };
  await sql.query(`update documents set facts = $1 where id = $2 and user_id = $3`, [
    JSON.stringify(facts),
    id,
    opts.userId,
  ]);
  await noteChange(opts.userId, "bid", `{who} queued ${facts.bidName} for the 4090.`);
  return { ok: true as const, id, name: facts.bidName };
}

export const startBidUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().trim().min(1).max(120),
        client: z.string().trim().max(120).optional(),
        filename: z.string().min(1),
        contentType: z.string().optional(),
        industryId: z.number().int().positive(),
        scoreCardId: z.number().int().positive(),
        totalChunks: z.number().int().min(1).max(24),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureIngest();
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const userIds = await shopUserIds((text, params) => sql.query(text, params), {
      shopId,
      userId: context.userId,
    });
    await requireShopScoreCard((text, params) => sql.query(text, params), {
      userIds,
      scoreCardId: data.scoreCardId,
      industryId: data.industryId,
    });
    await sql.query(`delete from bid_upload_chunks where upload_id in (select id from bid_uploads where created_at < now() - interval '1 day')`);
    await sql.query(`delete from bid_uploads where created_at < now() - interval '1 day'`);
    const id = `up-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    await sql.query(
      `insert into bid_uploads (id, user_id, filename, bid_name, client, content_type, industry_id, score_card_id, total_chunks)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        context.userId,
        data.filename.replace(/[/\\]/g, "").slice(0, 180) || "packet",
        data.name.trim(),
        (data.client || "").trim(),
        data.contentType || "application/pdf",
        data.industryId,
        data.scoreCardId,
        data.totalChunks,
      ],
    );
    return { id };
  });

export const putBidChunk = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().min(1).max(80),
        seq: z.number().int().min(0).max(23),
        base64: z.string().min(1),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureIngest();
    const sql = await getSql();
    const own = await sql.query<{ id: string }>(
      `select id from bid_uploads where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    if (!own[0]) throw new Error("Upload not found");
    const buf = Buffer.from(data.base64, "base64");
    if (buf.length === 0 || buf.length > BID_CHUNK + 64) throw new Error("Chunk is the wrong size");
    await sql.query(
      `insert into bid_upload_chunks (upload_id, seq, data) values ($1, $2, $3)
       on conflict (upload_id, seq) do update set data = excluded.data`,
      [data.id, data.seq, buf],
    );
    return { ok: true as const };
  });

export const finishBidUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureIngest();
    const sql = await getSql();
    const rows = await sql.query<{
      filename: string;
      bid_name: string;
      client: string;
      industry_id: number;
      score_card_id: number;
      total_chunks: number;
    }>(
      `select filename, bid_name, client, industry_id, score_card_id, total_chunks
       from bid_uploads where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    const upload = rows[0];
    if (!upload) throw new Error("Upload not found");
    const chunks = await sql.query<{ seq: number; data: unknown }>(
      `select seq, data from bid_upload_chunks where upload_id = $1 order by seq`,
      [data.id],
    );
    if (chunks.length !== Number(upload.total_chunks)) {
      throw new Error(`Got ${chunks.length} of ${upload.total_chunks} pieces for ${upload.filename}`);
    }
    const parts = chunks.map((chunk) => {
      const buf = chunkBytes(chunk.data);
      if (!buf) throw new Error(`Missing a piece of ${upload.filename}`);
      return buf;
    });
    const queued = await queueBidBuffer({
      userId: context.userId,
      name: upload.bid_name,
      client: upload.client,
      filename: upload.filename,
      buf: Buffer.concat(parts),
      industryId: Number(upload.industry_id),
      scoreCardId: Number(upload.score_card_id),
    });
    await sql.query(`delete from bid_upload_chunks where upload_id = $1`, [data.id]);
    await sql.query(`delete from bid_uploads where id = $1 and user_id = $2`, [data.id, context.userId]);
    return queued;
  });
