/**
 * JobNimbus customer API.
 * Contacts and jobs only. The partner API is not called.
 */
import { asList, asRecord, needCred, publicFetch, toCsv } from "../import-connect-core.ts";
import { registerConnector } from "./registry.ts";
import type { ConnectAdapter, PullSheet } from "./types.ts";

export const JOBNIMBUS_ALLOW = {
  hosts: ["app.jobnimbus.com"],
  paths: ["/api1/contacts", "/api1/jobs"],
};

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function listOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  return asList(asRecord(body).results);
}

export async function pullJobnimbus(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<PullSheet[]> {
  const apiKey = needCred(creds, "apiKey", "API key");
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  const contactsBody = await publicFetch("https://app.jobnimbus.com/api1/contacts", JOBNIMBUS_ALLOW, { headers }, fetchImpl);
  const jobsBody = await publicFetch("https://app.jobnimbus.com/api1/jobs", JOBNIMBUS_ALLOW, { headers }, fetchImpl);
  const seen = new Set<string>();
  const companies: string[][] = [];
  for (const row of listOf(contactsBody)) {
    const rec = asRecord(row);
    const name = text(rec.company) || text(rec.display_name) || [text(rec.first_name), text(rec.last_name)].filter(Boolean).join(" ");
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const phone = text(rec.mobile_phone) || text(rec.home_phone) || text(rec.work_phone);
    companies.push([name.slice(0, 200), phone]);
  }
  const jobs = listOf(jobsBody)
    .map((row) => {
      const rec = asRecord(row);
      const primary = asRecord(rec.primary);
      const number = text(rec.number) || text(rec.record_id);
      return [number.slice(0, 40), (text(rec.name) || number).slice(0, 200), text(primary.name).slice(0, 200)];
    })
    .filter((row) => row[0] && row[1]);
  const sheets: PullSheet[] = [];
  if (companies.length) {
    sheets.push({ kind: "crm_companies", filename: "jobnimbus-contacts.csv", csv: toCsv(["Company", "Phone"], companies), sourceFormat: "jobnimbus" });
  }
  if (jobs.length) {
    sheets.push({ kind: "jobs", filename: "jobnimbus-jobs.csv", csv: toCsv(["Job number", "Name", "Client"], jobs), sourceFormat: "jobnimbus" });
  }
  return sheets;
}

export const jobnimbusConnector = {
  id: "jobnimbus",
  label: "JobNimbus",
  allow: JOBNIMBUS_ALLOW,
  fields: [{ key: "apiKey", label: "API key", secret: true }],
  pull: pullJobnimbus,
} satisfies ConnectAdapter;

registerConnector(jobnimbusConnector);
