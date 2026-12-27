import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "../accounting-core.ts";
import { isAiExcluded } from "../ai-exclude.ts";
import { assertPublicUrl, pullConnection, saveConnection } from "../import-connect-core.ts";
import { commitShared } from "../shared-import-core.ts";
import type { ImportActor } from "../shared-import-meta.ts";
import { XERO_ALLOW } from "./xero.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const env = { BETTER_AUTH_SECRET: "crok-test-secret-key-0123456789" };
const SECRET = "xero-client-secret-value";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("Xero connector", () => {
  let q: Query;
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/connect/token")) {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      if (!auth.startsWith("Basic ") || auth.includes(SECRET)) return new Response("no", { status: 401 });
      return json({ access_token: "access-token" });
    }
    if (url.endsWith("/Contacts")) {
      return json({ Contacts: [{ Name: "Northwind", Phones: [{ PhoneNumber: "555" }] }] });
    }
    if (url.endsWith("/Items")) {
      return json({ Items: [{ Code: "Widget", Name: "Widget", Description: "A widget", SalesDetails: { UnitPrice: 10 }, PurchaseDetails: { UnitPrice: 4 } }] });
    }
    return new Response("missing", { status: 404 });
  };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(`insert into office_locations (shop_id, name, is_main) values ('doug', 'Main office', true)`);
  });

  it("stamps xero so the rows stay out of Local AI and skips payroll", async () => {
    assert.throws(() => assertPublicUrl("https://payroll.xero.com/api.xro/2.0/Employees", XERO_ALLOW), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://api.xero.com/payroll.xro/2.0/Employees", XERO_ALLOW), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://api.xero.com/practicemanager/3.1/client.api", XERO_ALLOW), /public connector/);
    await saveConnection(q, owner, "xero", {
      clientId: "cid",
      clientSecret: SECRET,
      refreshToken: "xero-refresh-token-value",
      tenantId: "tenant-1",
    }, env);
    const pulled = await pullConnection(q, owner, "xero", { fetchImpl, env });
    for (const batch of pulled.batches) await commitShared(q, owner, batch.id);
    for (const url of calls) assertPublicUrl(url, XERO_ALLOW);
    assert.equal(calls.some((url) => /payroll|practicemanager|xero\.com\/hq/i.test(url)), false);
    const company = (await q<{ source_format: string }>(`select source_format from crm_accounts where shop_id = 'doug' and name = 'Northwind'`))[0];
    assert.equal(company.source_format, "xero");
    assert.equal(isAiExcluded(company), true);
    const part = (await q<{ source_format: string; office_id: number }>(
      `select source_format, office_id from parts where part_number = 'Widget'`,
    ))[0];
    assert.equal(part.source_format, "xero");
    const main = (await q<{ id: number }>(`select id from office_locations where shop_id = 'doug' and is_main`))[0];
    assert.equal(part.office_id, main.id);
    assert.equal(isAiExcluded(part), true);
  });
});
