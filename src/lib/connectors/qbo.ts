/**
 * QuickBooks Online public Accounting API.
 * Token and company query only. Payments, Desktop, payroll and partner APIs are not called.
 */
import { ImportError } from "../shared-import-meta.ts";
import { asList, asRecord, needCred, publicFetch, refreshAccessToken, toCsv } from "../import-connect-core.ts";
import { registerConnector } from "./registry.ts";
import type { ConnectAdapter, PullSheet } from "./types.ts";

export const QBO_ALLOW = {
  hosts: ["oauth.platform.intuit.com", "quickbooks.api.intuit.com"],
  paths: ["/oauth2/v1/tokens/bearer", "/v3/company/"],
};

function text(value: unknown): string {
  return String(value ?? "").trim();
}

export async function pullQbo(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<PullSheet[]> {
  const clientId = needCred(creds, "clientId", "Client ID");
  const clientSecret = needCred(creds, "clientSecret", "Client secret");
  const refreshToken = needCred(creds, "refreshToken", "Refresh token");
  const realmId = needCred(creds, "realmId", "Company ID");
  if (!/^\d{1,20}$/.test(realmId)) throw new ImportError("Company ID must be the QuickBooks company number.");
  const access = await refreshAccessToken({
    url: "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    allow: QBO_ALLOW,
    clientId,
    clientSecret,
    refreshToken,
    basic: false,
    fetchImpl,
    creds,
  });
  const headers = { Authorization: `Bearer ${access}`, Accept: "application/json" };
  async function query(entity: string): Promise<unknown[]> {
    const url = `https://quickbooks.api.intuit.com/v3/company/${realmId}/query?query=${encodeURIComponent(`select * from ${entity} maxresults 1000`)}`;
    const body = asRecord(await publicFetch(url, QBO_ALLOW, { headers }, fetchImpl));
    return asList(asRecord(body.QueryResponse)[entity]);
  }
  const [customers, employees, items] = await Promise.all([query("Customer"), query("Employee"), query("Item")]);
  const sheets: PullSheet[] = [];
  const companies = customers
    .map((row) => {
      const rec = asRecord(row);
      return [text(rec.DisplayName), text(asRecord(rec.PrimaryPhone).FreeFormNumber)];
    })
    .filter((row) => row[0]);
  if (companies.length) {
    sheets.push({ kind: "crm_companies", filename: "qbo-customers.csv", csv: toCsv(["Company", "Phone"], companies), sourceFormat: "qbo" });
  }
  const people = employees
    .map((row) => {
      const rec = asRecord(row);
      return [text(rec.DisplayName), text(asRecord(rec.PrimaryEmailAddr).Address)];
    })
    .filter((row) => row[0]);
  if (people.length) {
    sheets.push({ kind: "employees", filename: "qbo-employees.csv", csv: toCsv(["Name", "Email"], people), sourceFormat: "qbo" });
  }
  const parts = items
    .map((row) => {
      const rec = asRecord(row);
      return [text(rec.Name), text(rec.Description), text(rec.UnitPrice), text(rec.PurchaseCost)];
    })
    .filter((row) => row[0]);
  if (parts.length) {
    sheets.push({ kind: "items", filename: "qbo-items.csv", csv: toCsv(["Name", "Description", "Price", "Cost"], parts), sourceFormat: "qbo" });
  }
  return sheets;
}

export const qboConnector = {
  id: "qbo",
  label: "QuickBooks Online",
  allow: QBO_ALLOW,
  fields: [
    { key: "clientId", label: "Client ID", secret: false },
    { key: "clientSecret", label: "Client secret", secret: true },
    { key: "refreshToken", label: "Refresh token", secret: true },
    { key: "realmId", label: "Company ID", secret: false },
  ],
  pull: pullQbo,
} satisfies ConnectAdapter;

registerConnector(qboConnector);
