/**
 * One GPU job per database. Bid OCR, receipt OCR, app Ollama, and image
 * generation take the single gpu_lease row. The host file
 * /run/lock/crok-gpu.lock is the card mutex across databases (image service,
 * Ollama gateway, and the node1 workers). This row is what the shop screen
 * reads, and a dead holder is reclaimed when expires_at passes.
 */
import { MAX_READ_ERRORS } from "./receipt-rules.ts";

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const GPU_BID_HOLDER = "gpu-bid";
export const GPU_RECEIPT_HOLDER = "gpu-receipt";
export const GPU_CHAT_HOLDER = "ollama";
export const GPU_IMAGE_HOLDER = "image";

/** Long enough for one model call. Progress and image polls extend it. */
export const GPU_LEASE_TTL_SEC = 12 * 60;
export const GPU_BID_MAX_TRIES = 3;

export type GpuLeaseView = {
  busy: boolean;
  holder: string;
  purpose: string;
  jobRef: string;
};

export type GpuAcquire =
  | { ok: true }
  | { ok: false; busyWith: string };

type LeaseRow = {
  holder: string;
  purpose: string;
  job_ref: string;
  expires_at: string | Date | null;
};

function at(now: Date): string {
  return now.toISOString();
}

function expires(now: Date, ttlSec: number): string {
  return new Date(now.getTime() + ttlSec * 1000).toISOString();
}

function expired(row: LeaseRow, now: Date): boolean {
  if (!row.holder) return true;
  if (row.expires_at == null) return false;
  const t = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(String(row.expires_at));
  return !Number.isFinite(t) || t <= now.getTime();
}

export async function readGpuLease(q: Query, now = new Date()): Promise<GpuLeaseView> {
  const rows = await q<LeaseRow>(
    `select holder, purpose, job_ref, expires_at from gpu_lease where id = 1`,
  );
  const row = rows[0];
  if (!row || expired(row, now)) return { busy: false, holder: "", purpose: "", jobRef: "" };
  return {
    busy: true,
    holder: row.holder,
    purpose: row.purpose || "another job",
    jobRef: row.job_ref || "",
  };
}

/**
 * Take the row when it is free or already expired. A live holder is never
 * replaced, including a second call with the same holder name.
 */
export async function tryAcquireGpuLease(
  q: Query,
  opts: { holder: string; purpose: string; jobRef: string; ttlSec?: number; now?: Date },
): Promise<GpuAcquire> {
  const now = opts.now ?? new Date();
  const ttl = opts.ttlSec ?? GPU_LEASE_TTL_SEC;
  const purpose = opts.purpose.slice(0, 160);
  const won = await q<{ holder: string }>(
    `update gpu_lease
        set holder = $1, purpose = $2, job_ref = $3, acquired_at = $4, expires_at = $5
      where id = 1
        and (holder = '' or expires_at <= $4::timestamptz)
      returning holder`,
    [opts.holder, purpose, opts.jobRef.slice(0, 160), at(now), expires(now, ttl)],
  );
  if (won[0]) return { ok: true };
  const view = await readGpuLease(q, now);
  return { ok: false, busyWith: view.purpose || "another job" };
}

export async function heartbeatGpuLease(
  q: Query,
  holder: string,
  ttlSec = GPU_LEASE_TTL_SEC,
  now = new Date(),
): Promise<boolean> {
  const rows = await q<{ holder: string }>(
    `update gpu_lease
        set expires_at = $3
      where id = 1 and holder = $1 and holder <> ''
        and (expires_at is null or expires_at > $2::timestamptz)
      returning holder`,
    [holder, at(now), expires(now, ttlSec)],
  );
  return Boolean(rows[0]);
}

export async function retargetGpuLease(
  q: Query,
  holder: string,
  opts: { purpose: string; jobRef: string; ttlSec?: number; now?: Date },
): Promise<boolean> {
  const now = opts.now ?? new Date();
  const ttl = opts.ttlSec ?? GPU_LEASE_TTL_SEC;
  const rows = await q<{ holder: string }>(
    `update gpu_lease
        set purpose = $2, job_ref = $3, expires_at = $5
      where id = 1 and holder = $1 and holder <> ''
        and (expires_at is null or expires_at > $4::timestamptz)
      returning holder`,
    [holder, opts.purpose.slice(0, 160), opts.jobRef.slice(0, 160), at(now), expires(now, ttl)],
  );
  return Boolean(rows[0]);
}

export async function releaseGpuLease(q: Query, holder: string): Promise<void> {
  await q(
    `update gpu_lease
        set holder = '', purpose = '', job_ref = '', acquired_at = null, expires_at = null
      where id = 1 and holder = $1`,
    [holder],
  );
}

const BID_STALE = "12 minutes";
const RECEIPT_STALE = "5 minutes";

/**
 * Drop an expired lease, then close OCR rows whose holder is gone.
 * A live lease keeps its row. A bid that has already been retried is rejected.
 * A receipt at the read cap is marked extracted so it leaves the queue for a person.
 */
export async function reclaimStaleGpuWork(q: Query, now = new Date()): Promise<void> {
  const stamp = at(now);
  await q(
    `update gpu_lease
        set holder = '', purpose = '', job_ref = '', acquired_at = null, expires_at = null
      where id = 1 and holder <> '' and expires_at is not null and expires_at <= $1::timestamptz`,
    [stamp],
  );
  await reclaimKind(q, now, "bid", BID_STALE, GPU_BID_MAX_TRIES, "rejected");
  await reclaimKind(q, now, "expense", RECEIPT_STALE, MAX_READ_ERRORS, "extracted");
}

async function reclaimKind(
  q: Query,
  now: Date,
  kind: "bid" | "expense",
  stale: string,
  cap: number,
  terminal: "rejected" | "extracted",
): Promise<void> {
  const stamp = at(now);
  const ref = kind === "bid" ? "bid:" : "receipt:";
  const rows = await q<{ id: number; read_errors: number; facts: string }>(
    `select id, coalesce(read_errors, 0)::int as read_errors, facts
       from documents d
      where coalesce(d.kind, 'expense') = $2
        and d.status = 'ocr'
        and d.updated_at < $1::timestamptz - interval '${stale}'
        and not exists (
          select 1 from gpu_lease g
           where g.id = 1 and g.holder <> '' and g.expires_at > $1::timestamptz
             and g.job_ref = $3 || d.id::text
        )`,
    [stamp, kind, ref],
  );
  for (const row of rows) {
    const tries = Number(row.read_errors) + 1;
    if (tries >= cap) {
      const msg =
        kind === "bid"
          ? "GPU timed out. The packet was not scored."
          : "GPU timed out. Enter this receipt by hand.";
      let facts: Record<string, unknown> = {};
      try {
        facts = JSON.parse(row.facts || "{}") as Record<string, unknown>;
      } catch {
        facts = {};
      }
      if (kind === "expense") facts.summary = msg;
      await q(
        `update documents
            set status = $1, read_errors = $2, ocr_text = $3, facts = $4, updated_at = $5
          where id = $6 and status = 'ocr'`,
        [terminal, tries, msg, JSON.stringify(facts), stamp, row.id],
      );
    } else {
      await q(
        `update documents
            set status = 'queued', read_errors = $1, updated_at = $2
          where id = $3 and status = 'ocr'`,
        [tries, stamp, row.id],
      );
    }
  }
}
