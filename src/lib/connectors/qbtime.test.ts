import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "../accounting-core.ts";
import { isAiExcluded, knownSourceFormat } from "../ai-exclude.ts";
import { assertPublicUrl, pullConnection, saveConnection } from "../import-connect-core.ts";
import { commitShared } from "../shared-import-core.ts";
import type { ImportActor } from "../shared-import-meta.ts";
import { QBTIME_ALLOW } from "./qbtime.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const env = { BETTER_AUTH_SECRET: "crok-test-secret-key-0123456789" };
const SECRET = "qbtime-access-token-value";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("QuickBooks Time connector", () => {
  let q: Query;
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/users")) {
      return json({ results: { users: { "8": { id: 8, first_name: "Pat", last_name: "Lee", email: "pat@shop.test" } } } });
    }
    if (url.endsWith("/timesheets")) {
      return json({
        results: { timesheets: { "1": { id: 1, user_id: 9, date: "2026-10-12", duration: 28800 } } },
        supplemental_data: { users: { "9": { id: 9, first_name: "Sam", last_name: "Lee" } } },
      });
    }
    return new Response("missing", { status: 404 });
  };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(`insert into employees (shop_id, user_id, name, email, role) values ('doug', 'sam', 'Sam Lee', 'sam@shop.test', 'estimator')`);
  });

  it("pulls users and timesheets from the public API and leaves partner hosts alone", async () => {
    assert.equal(knownSourceFormat("qbtime"), null);
    assert.equal(isAiExcluded({ source_format: "qbtime" }), false);
    assert.throws(() => assertPublicUrl("https://partner.intuit.com/tsheets/v1", QBTIME_ALLOW), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://rest.tsheets.com/api/v1/partners", QBTIME_ALLOW), /Partner-only/);
    await saveConnection(q, owner, "qbtime", { token: SECRET }, env);
    const pulled = await pullConnection(q, owner, "qbtime", { fetchImpl, env });
    for (const batch of pulled.batches) await commitShared(q, owner, batch.id);
    for (const url of calls) {
      assertPublicUrl(url, QBTIME_ALLOW);
      assert.equal(url.includes(SECRET), false);
    }
    assert.equal(calls.some((url) => /partner/i.test(url)), false);
    const pat = (await q<{ source_format: string }>(`select source_format from employees where shop_id = 'doug' and name = 'Pat Lee'`))[0];
    assert.equal(pat.source_format, "qbtime");
    assert.equal(isAiExcluded(pat), false);
    const seg = (await q<{ hours: string; source_format: string }>(
      `select hours::text, source_format from time_segments where user_id = 'sam'`,
    ))[0];
    assert.equal(Number(seg.hours), 8);
    assert.equal(seg.source_format, "qbtime");
    assert.equal(isAiExcluded(seg), false);
  });
});