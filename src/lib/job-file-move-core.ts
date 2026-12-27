import { createHash, randomBytes } from "node:crypto";

/**
 * Module volumes, phase 6: move job file bytes out of Postgres (bytea) onto the Job volume
 * through the files host. Each file is copied, read back and checked by SHA-256 before the
 * row is pointed at the host copy and its inline bytes are cleared. A failed check leaves the
 * row exactly as it was. Running it again only picks up rows that still carry inline bytes.
 */

export type Q = { query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> };

export type FileHost = {
  put(id: string, bytes: Buffer): Promise<void>;
  get(id: string): Promise<Buffer | null>;
};

export type MoveSource = "shop_files" | "field_files";

export const MAX_BATCH_FILES = 25;
export const MAX_BATCH_BYTES = 60 * 1024 * 1024;
/**
 * The files host (scripts/files-host-inbox.py) refuses any PUT body over 16,777,216 bytes (16 MiB) with 413.
 * Slices stay at 1,000,000 bytes so they also fit under common proxy body limits.
 */
export const HOST_MAX_BODY = 16_777_216;
export const SLICE_BYTES = 1_000_000;

export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export function newHostId(source: MoveSource, rowId: number) {
  const tag = source === "shop_files" ? "sf" : "ff";
  return `${tag}${rowId}x${randomBytes(8).toString("hex")}`.slice(0, 32);
}

export function cleanHostId(id: string) {
  const clean = id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
  if (clean.length < 8) throw new Error("Bad file host id");
  return clean;
}

export type MoveStatus = { source: MoveSource; inlineFiles: number; inlineBytes: number; movedFiles: number }[];

async function has(sql: Q, table: MoveSource) {
  const r = await sql.query<{ t: string | null }>(`select to_regclass($1)::text as t`, [table]);
  return Boolean(r[0]?.t);
}

export async function moveStatus(sql: Q): Promise<MoveStatus> {
  const out: MoveStatus = [];
  for (const source of ["field_files", "shop_files"] as const) {
    if (!(await has(sql, source))) {
      out.push({ source, inlineFiles: 0, inlineBytes: 0, movedFiles: 0 });
      continue;
    }
    const r = await sql.query<{ n: number; b: string | number; m: number }>(
      `select count(*) filter (where data is not null)::int as n,
              coalesce(sum(octet_length(data)) filter (where data is not null), 0)::bigint as b,
              count(*) filter (where moved_at is not null)::int as m
       from ${source}`,
    );
    out.push({ source, inlineFiles: Number(r[0]?.n) || 0, inlineBytes: Number(r[0]?.b) || 0, movedFiles: Number(r[0]?.m) || 0 });
  }
  return out;
}

export type BatchResult = { moved: number; failed: number; bytes: number; remaining: number; errors: string[] };

/** Copy one batch. Never deletes anything on the host, never touches rows without inline bytes. */
export async function moveBatch(sql: Q, host: FileHost, userId: string, opts?: { maxFiles?: number; maxBytes?: number }): Promise<BatchResult> {
  const maxFiles = Math.min(opts?.maxFiles ?? MAX_BATCH_FILES, MAX_BATCH_FILES);
  const maxBytes = Math.min(opts?.maxBytes ?? MAX_BATCH_BYTES, MAX_BATCH_BYTES);
  const result: BatchResult = { moved: 0, failed: 0, bytes: 0, remaining: 0, errors: [] };
  let budget = maxFiles;
  for (const source of ["field_files", "shop_files"] as const) {
    if (!(await has(sql, source)) || budget <= 0) continue;
    // Skip rows that already failed in this run window so one bad file cannot stall the queue.
    const rows = await sql.query<{ id: number; size: number; name: string | null }>(
      `select s.id, octet_length(s.data)::int as size, s.filename as name from ${source} s
       where s.data is not null
         and not exists (select 1 from job_file_move_log l where l.source = $1 and l.row_id = s.id and not l.ok and l.created_at > now() - interval '10 minutes')
       order by s.id limit $2`,
      [source, budget],
    );
    for (const row of rows) {
      if (result.bytes > 0 && result.bytes + Number(row.size) > maxBytes) break;
      budget -= 1;
      const id = Number(row.id);
      const hostId = newHostId(source, id);
      try {
        const got = await sql.query<{ data: Buffer | Uint8Array | null }>(`select data from ${source} where id = $1`, [id]);
        if (!got[0]?.data) continue;
        const bytes = Buffer.from(got[0].data);
        const sum = sha256(bytes);
        await host.put(hostId, bytes);
        const back = await host.get(hostId);
        if (!back || back.length !== bytes.length || sha256(back) !== sum) throw new Error("Read-back did not match");
        const updated =
          source === "shop_files"
            ? await sql.query<{ id: number }>(
                `update shop_files set host_id = $2, sha256 = $3, moved_at = now(), data = null
                 where id = $1 and data is not null and octet_length(data) = $4 returning id`,
                [id, hostId, sum, bytes.length],
              )
            : await sql.query<{ id: number }>(
                `update field_files set body = $2, sha256 = $3, moved_at = now(), data = null
                 where id = $1 and data is not null and octet_length(data) = $4 returning id`,
                [id, `host:${hostId}`, sum, bytes.length],
              );
        if (!updated[0]) throw new Error("Row changed during the copy; left as it was");
        await sql.query(
          `insert into job_file_move_log (source, row_id, host_id, bytes, sha256, ok, moved_by) values ($1, $2, $3, $4, $5, true, $6)`,
          [source, id, hostId, bytes.length, sum, userId],
        );
        result.moved += 1;
        result.bytes += bytes.length;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        result.failed += 1;
        const label = `${row.name ? `${row.name}, ` : ""}${(Number(row.size) / 1_000_000).toFixed(1)} MB`;
        result.errors.push(`${source} #${id} (${label}): ${msg}`.slice(0, 300));
        await sql.query(
          `insert into job_file_move_log (source, row_id, host_id, ok, error, moved_by) values ($1, $2, $3, false, $4, $5)`,
          [source, id, hostId, msg.slice(0, 500), userId],
        );
      }
    }
  }
  result.remaining = (await moveStatus(sql)).reduce((n, s) => n + s.inlineFiles, 0);
  return result;
}

/** The files host on the files container (drop protocol: PUT with offset slices, GET whole file). */
export function dropHost(base: string, token: string, f: typeof fetch = fetch, extraHeaders: Record<string, string> = {}): FileHost {
  const root = base.replace(/\/$/, "");
  const auth = { authorization: `Bearer ${token}`, "x-drop-token": token, ...extraHeaders };
  return {
    async put(id, bytes) {
      const clean = cleanHostId(id);
      for (let offset = 0; offset < bytes.length || offset === 0; offset += SLICE_BYTES) {
        const res = await f(`${root}/drop/${clean}`, {
          method: "PUT",
          headers: {
            ...auth,
            "x-drop-offset": String(offset),
            "x-retention": "none",
            "content-type": "application/octet-stream",
          },
          body: new Uint8Array(bytes.subarray(offset, offset + SLICE_BYTES)),
        });
        if (!res.ok) {
          const mb = (bytes.length / 1_000_000).toFixed(1);
          const hint = res.status === 413 ? " — piece too large for the host or proxy" : "";
          throw new Error(`File host refused the copy (${res.status}) at byte ${offset} of ${mb} MB${hint}`);
        }
        if (bytes.length === 0) break;
      }
    },
    async get(id) {
      const res = await f(`${root}/drop/${cleanHostId(id)}`, { headers: auth });
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
