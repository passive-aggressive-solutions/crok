/**
 * Xero public Accounting API.
 * Identity token, Contacts and Items only. Payroll, Practice Manager and Xero HQ are not called.
 * Every sheet is stamped xero so Local AI leaves the rows out.
 */
import { asList, asRecord, needCred, publicFetch, refreshAccessToken, toCsv } from "../import-connect-core.ts";
import { registerConnector } from "./registry.ts";
import type { ConnectAdapter, PullSheet } from "./types.ts";

export const XERO_ALLOW = {
  hosts: ["identity.xero.com", "api.xero.com"],
  paths: ["/connect/token", "/api.xro/2.0/contacts", "/api.xro/2.0/items"],
};

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function phoneOf(row: Record<string, unknown>): string {
  for (const entry of asList(row.Phones)) {
    const number = text(asRecord(entry).PhoneNumber);
    if (number) return number;
  }
  return "";
}

export async function pullXero(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<PullSheet[]> {
  const clientId = needCred(creds, "clientId", "Client ID");
  const clientSecret = needCred(creds, "clientSecret", "Client secret");
  const refreshToken = needCred(creds, "refreshToken", "Refresh token");
  const tenantId = needCred(creds, "tenantId", "Tenant ID");
  const access = await refreshAccessToken({
    url: "https://identity.xero.com/connect/token",
    allow: XERO_ALLOW,
    clientId,
    clientSecret,
    refreshToken,
    basic: true,
    fetchImpl,
    creds,
  });
  const headers = { Authorization: `Bearer ${access}`, Accept: "application/json", "Xero-Tenant-Id": tenantId };
  const contactsBody = asRecord(await publicFetch("https://api.xero.com/api.xro/2.0/Contacts", XERO_ALLOW, { headers }, fetchImpl));
  const itemsBody = asRecord(await publicFetch("https://api.xero.com/api.xro/2.0/Items", XERO_ALLOW, { headers }, fetchImpl));
  const sheets: PullSheet[] = [];
  const companies = asList(contactsBody.Contacts)
    .map((row) => {
      const rec = asRecord(row);
      return [text(rec.Name), phoneOf(rec)];
    })
    .filter((row) => row[0]);
  if (companies.length) {
    sheets.push({ kind: "crm_companies", filename: "xero-contacts.csv", csv: toCsv(["Company", "Phone"], companies), sourceFormat: "xero" });
  }
  const parts = asList(itemsBody.Items)
    .map((row) => {
      const rec = asRecord(row);
      return [text(rec.Name) || text(rec.Code), text(rec.Description), text(asRecord(rec.SalesDetails).UnitPrice), text(asRecord(rec.PurchaseDetails).UnitPrice)];
    })
    .filter((row) => row[0]);
  if (parts.length) {
    sheets.push({ kind: "items", filename: "xero-items.csv", csv: toCsv(["Name", "Description", "Price", "Cost"], parts), sourceFormat: "xero" });
  }
  return sheets;
}

export const xeroConnector = {
  id: "xero",
  label: "Xero",
  allow: XERO_ALLOW,
  fields: [
    { key: "clientId", label: "Client ID", secret: false },
    { key: "clientSecret", label: "Client secret", secret: true },
    { key: "refreshToken", label: "Refresh token", secret: true },
    { key: "tenantId", label: "Tenant ID", secret: false },
  ],
  pull: pullXero,
} satisfies ConnectAdapter;

registerConnector(xeroConnector);
