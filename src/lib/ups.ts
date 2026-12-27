import { ingestTokenOk } from "@/lib/ingest";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { defaultOutlets, type UpsReading } from "@/lib/cluster-model";

let ready = false;

async function ensureUps() {
  if (ready) return;
  const sql = await getSql();
  await requireTables((text, params) => sql.query(text, params), ["ups_readings"], "UPS readings");
  ready = true;
}

export type UpsIngest = {
  chargePct: number;
  loadPct: number;
  runtimeMinutes?: number;
  runtimeDays?: number;
  inputVac: number;
  outputVac: number;
  batteryTempC?: number;
  lastTest?: string;
  status?: "online" | "battery" | "fault";
  vendor?: string;
  model?: string;
  comm?: string;
  source?: string;
  runtimeSeconds?: number;
  rawStatus?: string;
  inputAmp?: number;
  inputHz?: number;
  outputAmp?: number;
  outputHz?: number;
  outputVa?: number;
  outputWatts?: number;
  batteryVdc?: number;
  groups?: { id: number; label?: string; on: boolean }[];
};

export function tokenOk(header: string | null): boolean {
  return ingestTokenOk(header);
}

export async function saveUpsReading(input: UpsIngest): Promise<UpsReading> {
  await ensureUps();
  const runtimeDays =
    input.runtimeDays ??
    (typeof input.runtimeSeconds === "number"
      ? input.runtimeSeconds / 86400
      : typeof input.runtimeMinutes === "number"
        ? input.runtimeMinutes / 1440
        : 0);
  const raw = (input.rawStatus ?? "").toUpperCase();
  let status: UpsReading["status"] = input.status ?? "online";
  if (/\bOB\b/.test(raw) && !/\bOL\b/.test(raw)) status = "battery";
  if (raw.includes("ALARM") || raw.includes("FSD")) status = "fault";
  const row: UpsReading = {
    vendor: input.vendor ?? "Vertiv",
    model: input.model ?? "GXT5-6KL630RT5UXLN",
    comm: input.comm ?? "NODE-1 NUT snmp-ups v3 → 192.0.2.156",
    status,
    chargePct: Number(input.chargePct) || 0,
    loadPct: Number(input.loadPct) || 0,
    runtimeDays,
    inputVac: Number(input.inputVac) || 0,
    outputVac: Number(input.outputVac) || 0,
    batteryTempC: Number(input.batteryTempC) || 0,
    lastTest: input.lastTest ?? "",
    live: true,
    ageSec: 0,
    source: input.source ?? "nut",
    rawStatus: input.rawStatus ?? "",
    inputAmp: Number(input.inputAmp) || 0,
    inputHz: Number(input.inputHz) || 0,
    outputAmp: Number(input.outputAmp) || 0,
    outputHz: Number(input.outputHz) || 0,
    outputVa: Number(input.outputVa) || 0,
    outputWatts: Number(input.outputWatts) || 0,
    batteryVdc: Number(input.batteryVdc) || 0,
    eco: raw.includes("BYPASS"),
    outlets: defaultOutlets(
      Number(input.outputVac) || 241,
      Number(input.outputWatts) || 0,
      input.groups,
    ),
  };
  const sql = await getSql();
  await sql.query("delete from ups_readings where shop_id = $1", ["shop"]);
  await sql.query(
    "insert into ups_readings (shop_id, payload, recorded_at) values ($1, $2, now())",
    ["shop", JSON.stringify(row)],
  );
  return row;
}

export async function latestUpsReading(): Promise<UpsReading | null> {
  await ensureUps();
  const sql = await getSql();
  const rows = await sql.query<{ payload: string; recorded_at: string }>(
    "select payload, recorded_at from ups_readings where shop_id = $1 order by recorded_at desc limit 1",
    ["shop"],
  );
  const hit = rows[0];
  if (!hit) return null;
  try {
    const data = JSON.parse(hit.payload) as UpsReading;
    const ageSec = Math.max(0, (Date.now() - new Date(hit.recorded_at).getTime()) / 1000);
    return { ...data, live: ageSec < 90, ageSec };
  } catch {
    return null;
  }
}
