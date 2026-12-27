import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "../accounting-core.ts";
import { isAiExcluded } from "../ai-exclude.ts";
import { assertPublicUrl, pullConnection, saveConnection } from "../import-connect-core.ts";
import { commitShared } from "../shared-import-core.ts";
import type { ImportActor } from "../shared-import-meta.ts";
import { QBO_ALLOW } from "./qbo.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const env = { BETTER_AUTH_SECRET: "crok-test-secret-key-0123456789" };
const SECRET = "qbo-client-secret-value";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("QuickBooks Online connector", () => {
  let q: Query;
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("tokens/bearer")) return json({ access_token: "access-token" });
    if (url.includes("Customer")) return json({ QueryResponse: { Customer: [{ DisplayName: "Northwind", PrimaryPhone: { FreeFormNumber: "555" } }] } });
    if (url.includes("Employee")) return json({ QueryResponse: { Employee: [{ DisplayName: "Ada", PrimaryEmailAddr: { Address: "ada@shop.test" } }] } });
    if (url.includes("Item")) return json({ QueryResponse: { Item: [{ Name: "Widget", Description: "A widget", UnitPrice: 10, PurchaseCost: 4 }] } });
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

  it("skips payments and partner APIs and stages public customers, employees and items", async () => {
    assert.throws(() => assertPublicUrl("https://quickbooks.api.intuit.com/v4/payments/charges", QBO_ALLOW), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://partner.intuit.com/v1/apps", QBO_ALLOW), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://developer.intuit.com/partner/apps", QBO_ALLOW), /Partner-only|public connector/);
    await saveConnection(q, owner, "qbo", {
      clientId: "cid",
      clientSecret: SECRET,
      refreshToken: "qbo-refresh-token-value",
      realmId: "12345",
    }, env);
    const status = JSON.stringify(await pullConnection(q, owner, "qbo", { fetchImpl, env }).then(async (pulled) => {
      for (const batch of pulled.batches) await commitShared(q, owner, batch.id);
      return pulled;
    }));
    assert.equal(status.includes(SECRET), false);
    assert.ok(calls.length >= 4);
    for (const url of calls) assertPublicUrl(url, QBO_ALLOW);
    assert.equal(calls.some((url) => /payments|partner|desktop/i.test(url)), false);
    const company = (await q<{ source_format: string }>(`select source_format from crm_accounts where shop_id = 'doug' and name = 'Northwind'`))[0];
    assert.equal(company.source_format, "qbo");
    assert.equal(isAiExcluded(company), false);
    const ada = (await q<{ source_format: string }>(`select source_format from employees where shop_id = 'doug' and name = 'Ada'`))[0];
    assert.equal(ada.source_format, "qbo");
    const part = (await q<{ source_format: string; unit_cost: string; office_id: number }>(
      `select source_format, unit_cost::text, office_id from parts where part_number = 'Widget'`,
    ))[0];
    assert.equal(part.source_format, "qbo");
    assert.equal(Number(part.unit_cost), 4);
    const main = (await q<{ id: number }>(`select id from office_locations where shop_id = 'doug' and is_main`))[0];
    assert.equal(part.office_id, main.id);
  });
});
