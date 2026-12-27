// node:fs and node:path load lazily: this module is reachable from client code (jobs.ts), and a
// top-level node:fs import crashes the dev client ("externalized for browser compatibility").
const nodeFs = () => import("node:fs");
const nodePath = () => import("node:path");
import { EstimateLockError, WON_ESTIMATE_LOCK, proposalIsEditable, wonCopyIsLocked } from "@/lib/accepted-estimate-lock";
import { csvBool, csvNum, parseCsv } from "@/lib/csv";
import type { Sql } from "@/lib/db";

const inflight = new Map<string, Promise<void>>();
const scannedLines = new Set<string>();
let lineFileLines: string[] | null = null;

async function dataFile(name: string): Promise<string | null> {
  const [{ existsSync }, { join }] = await Promise.all([nodeFs(), nodePath()]);
  const candidates = [
    join(process.cwd(), "data/catalog", name),
    join(process.cwd(), "attachments", name),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

export function parseJobNumber(number: string): { year: number; seq: number } {
  const compact = number.trim();
  const yy = compact.match(/^(\d{2})-(\d+)$/);
  if (yy) return { year: 2000 + Number(yy[1]), seq: Number(yy[2]) };
  const full = compact.match(/^(\d+)-(\d{4})$/);
  if (full) return { year: Number(full[2]), seq: Number(full[1]) };
  return { year: new Date().getFullYear(), seq: 0 };
}

async function lineRows(): Promise<string[]> {
  if (lineFileLines) return lineFileLines;
  const { readFileSync } = await nodeFs();
  const path = await dataFile("lineitems.csv");
  lineFileLines = path ? readFileSync(path, "utf8").split(/\r?\n/) : [];
  return lineFileLines;
}

export async function prepareEstimates(sql: Sql, userId: string): Promise<void> {
  let run = inflight.get(userId);
  if (!run) {
    run = seedShopEstimates(sql, userId).finally(() => {
      inflight.delete(userId);
    });
    inflight.set(userId, run);
  }
  await run;
}

async function seedShopEstimates(sql: Sql, userId: string): Promise<void> {
  const existing = await sql.query<{ n: number }>(
    "select count(*)::int as n from projects where user_id = $1",
    [userId],
  );
  if (Number(existing[0]?.n ?? 0) >= 10_000) return;
  const path = await dataFile("projects.csv");
  if (!path) return;
  const { readFileSync } = await nodeFs();
  const rows = parseCsv(readFileSync(path, "utf8"));
  const ready = rows
    .map((r) => {
      const number = (r.number ?? "").trim();
      if (!number) return null;
      const { year, seq } = parseJobNumber(number);
      return {
        year,
        seq,
        number,
        name: (r.name ?? "").trim() || "Untitled",
        client: (r.client ?? "").trim(),
        description: r.description ?? "",
        overhead: csvNum(r.overhead_pct) || 0.1,
        profit: csvNum(r.profit_pct) || 0.15,
        tax: csvNum(r.tax_pct) || 0.0825,
        exempt: csvBool(r.tax_exempt),
      };
    })
    .filter((r): r is NonNullable<typeof r> => Boolean(r));

  for (let i = 0; i < ready.length; i += 200) {
    const chunk = ready.slice(i, i + 200);
    const params: unknown[] = [];
    const tuples = chunk.map((r, idx) => {
      const b = idx * 12;
      params.push(
        userId,
        r.year,
        r.seq,
        r.number,
        r.name,
        r.client,
        r.description,
        r.overhead,
        r.profit,
        r.tax,
        r.exempt,
        "estimate",
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12})`;
    });
    await sql.query(
      `insert into projects (
         user_id, year, seq, number, name, client, description,
         overhead_pct, profit_pct, tax_pct, tax_exempt, status
       ) values ${tuples.join(",")}
       on conflict (user_id, number) do nothing`,
      params,
    );
  }
}

export async function importLinesForProject(
  sql: Sql,
  userId: string,
  projectId: number,
  number: string,
): Promise<number> {
  const key = `${userId}:${number}`;
  if (scannedLines.has(key)) return 0;
  const parent = await sql.query<{ status: string; bid_state: string | null }>(
    `select status, bid_state from projects where id = $1`,
    [projectId],
  );
  if (wonCopyIsLocked(parent[0]?.status)) throw new EstimateLockError(WON_ESTIMATE_LOCK);
  if (!proposalIsEditable(parent[0]?.status, parent[0]?.bid_state)) return 0;
  scannedLines.add(key);
  const prefix = `${number},`;
  const lines = await lineRows();
  if (lines.length < 2) return 0;
  const rows: {
    section: string;
    part: string;
    description: string;
    qty: number;
    unit: string;
    cost: number;
  }[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith(prefix)) continue;
    const cols = splitCsvLine(line);
    const sectionRaw = (cols[1] ?? "").trim() || "Misc";
    rows.push({
      section: sectionRaw,
      part: (cols[2] ?? "").trim(),
      description: (cols[3] ?? "").trim() || (cols[2] ?? "").trim() || sectionRaw,
      qty: csvNum(cols[4]) || 0,
      unit: (cols[5] ?? "ea").trim() || "ea",
      cost: csvNum(cols[6]),
    });
  }
  if (!rows.length) return 0;
  for (let i = 0; i < rows.length; i += 80) {
    const chunk = rows.slice(i, i + 80);
    const params: unknown[] = [];
    const tuples = chunk.map((r, idx) => {
      const b = idx * 9;
      params.push(
        userId,
        projectId,
        r.section,
        r.part,
        r.description,
        r.qty,
        r.unit,
        r.cost,
        i + idx + 1,
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`;
    });
    await sql.query(
      `insert into line_items (
         user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order
       ) values ${tuples.join(",")}`,
      params,
    );
  }
  return rows.length;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQ = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}
