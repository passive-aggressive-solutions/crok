import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "../accounting-core.ts";
import { isAiExcluded } from "../ai-exclude.ts";
import { assertPublicUrl, listConnections, pullConnection, saveConnection } from "../import-connect-core.ts";
import { commitShared } from "../shared-import-core.ts";
import type { ImportActor } from "../shared-import-meta.ts";
import { JOBNIMBUS_ALLOW } from "./jobnimbus.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const env = { BETTER_AUTH_SECRET: "crok-test-secret-key-0123456789" };
const SECRET = "jobnimbus-api-key-value";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("JobNimbus connector", () => {
  let q: Query;
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/contacts")) {
      return json({
        count: 2,
        results: [
          { display_name: "Acme Roofing", company: "Acme Roofing", mobile_phone: "555" },
          { display_name: "Ada", company: "Acme Roofing", first_name: "Ada", last_name: "Lee" },
        ],
      });
    }
    if (url.endsWith("/jobs")) {
      return json({ results: [{ number: "000011-2026", name: "Roof", primary: { name: "Acme Roofing" } }] });
    }
    return new Response("missing", { status: 404 });
  };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("pulls contacts and jobs from the customer API and skips partners", async () => {
    assert.throws(() => assertPublicUrl("https://app.jobnimbus.com/api1/partners", JOBNIMBUS_ALLOW), /Partner-only/);
    await saveConnection(q, owner, "jobnimbus", { apiKey: SECRET }, env);
    const status = JSON.stringify(await listConnections(q, owner));
    assert.equal(status.includes(SECRET), false);
    const pulled = await pullConnection(q, owner, "jobnimbus", { fetchImpl, env });
    for (const batch of pulled.batches) await commitShared(q, owner, batch.id);
    for (const url of calls) {
      assertPublicUrl(url, JOBNIMBUS_ALLOW);
      assert.equal(url.includes(SECRET), false);
    }
    assert.equal(calls.some((url) => /partners/i.test(url)), false);
    const company = (await q<{ n: number; source_format: string }>(
      `select count(*)::int as n, min(source_format) as source_format from crm_accounts where shop_id = 'doug' and name = 'Acme Roofing'`,
    ))[0];
    assert.equal(company.n, 1);
    assert.equal(company.source_format, "jobnimbus");
    assert.equal(isAiExcluded({ source_format: company.source_format }), false);
    const job = (await q<{ client: string; source_format: string }>(
      `select client, source_format from field_jobs where shop_id = 'doug' and number = '000011-2026'`,
    ))[0];
    assert.equal(job.client, "Acme Roofing");
    assert.equal(job.source_format, "jobnimbus");
  });
});