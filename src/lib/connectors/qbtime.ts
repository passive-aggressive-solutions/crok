/**
 * QuickBooks Time public TSheets API.
 * Users and timesheets only. Partner Intuit APIs are not called.
 * Timesheet rows go through the shared importer, which keeps weekend hours
 * straight until 40 and refuses a closed week.
 */
import { asRecord, needCred, publicFetch, toCsv } from "../import-connect-core.ts";
import { registerConnector } from "./registry.ts";
import type { ConnectAdapter, PullSheet } from "./types.ts";

export const QBTIME_ALLOW = {
  hosts: ["rest.tsheets.com"],
  paths: ["/api/v1/users", "/api/v1/timesheets"],
};

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function personName(row: Record<string, unknown>): string {
  return [text(row.first_name), text(row.last_name)].filter(Boolean).join(" ");
}

function hoursOf(seconds: unknown): string {
  const hours = Number(seconds) / 3600;
  if (!Number.isFinite(hours) || hours <= 0) return "";
  return String(Math.round(hours * 100) / 100);
}

export async function pullQbtime(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<PullSheet[]> {
  const token = needCred(creds, "token", "Access token");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const usersBody = asRecord(await publicFetch("https://rest.tsheets.com/api/v1/users", QBTIME_ALLOW, { headers }, fetchImpl));
  const timeBody = asRecord(await publicFetch("https://rest.tsheets.com/api/v1/timesheets", QBTIME_ALLOW, { headers }, fetchImpl));
  const users = asRecord(asRecord(usersBody.results).users);
  const supplemental = asRecord(asRecord(timeBody.supplemental_data).users);
  const names = new Map<string, string>();
  for (const [id, row] of Object.entries(users)) names.set(id, personName(asRecord(row)));
  for (const [id, row] of Object.entries(supplemental)) {
    const name = personName(asRecord(row));
    if (name) names.set(id, name);
  }
  const sheets: PullSheet[] = [];
  const roster = Object.values(users)
    .map((row) => {
      const rec = asRecord(row);
      return [personName(rec), text(rec.email)];
    })
    .filter((row) => row[0]);
  if (roster.length) {
    sheets.push({ kind: "employees", filename: "qbtime-users.csv", csv: toCsv(["Name", "Email"], roster), sourceFormat: "qbtime" });
  }
  const timesheets = Object.values(asRecord(asRecord(timeBody.results).timesheets))
    .map((row) => {
      const rec = asRecord(row);
      const name = names.get(text(rec.user_id)) ?? "";
      return [name, text(rec.date), hoursOf(rec.duration)];
    })
    .filter((row) => row[0] && row[1] && row[2]);
  if (timesheets.length) {
    sheets.push({ kind: "timesheets", filename: "qbtime-timesheets.csv", csv: toCsv(["Employee", "Date", "Hours"], timesheets), sourceFormat: "qbtime" });
  }
  return sheets;
}

export const qbtimeConnector = {
  id: "qbtime",
  label: "QuickBooks Time",
  allow: QBTIME_ALLOW,
  fields: [{ key: "token", label: "Access token", secret: true }],
  pull: pullQbtime,
} satisfies ConnectAdapter;

registerConnector(qbtimeConnector);
