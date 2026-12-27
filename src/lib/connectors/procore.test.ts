import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "../accounting-core.ts";
import { isAiExcluded } from "../ai-exclude.ts";
import { assertPublicUrl, pullConnection, saveConnection } from "../import-connect-core.ts";
import { commitShared, previewShared } from "../shared-import-core.ts";
import type { ImportActor } from "../shared-import-meta.ts";
import { PROCORE_ALLOW } from "./procore.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const env = { BETTER_AUTH_SECRET: "crok-test-secret-key-0123456789" };
const SECRET = "procore-client-secret-value";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("Procore connector", () => {
  let q: Query;
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/oauth/token")) return json({ access_token: "access-token" });
    if (url.includes("/projects")) return json([{ id: 4, name: "Tank", project_number: "000010-2026" }]);
    if (url.includes("/cost_codes")) return json([{ id: 9, full_code: "AB-1", name: "Steel" }]);
    return new Response("missing", { status: 404 });
  };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("pulls projects and cost codes from the standard REST API and skips DMSA", async () => {
    assert.throws(() => assertPublicUrl("https://api.procore.com/rest/v1.0/dmsa/permissions", PROCORE_ALLOW), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://marketplace.procore.com/apps", PROCORE_ALLOW), /public connector/);
    await saveConnection(q, owner, "procore", {
      clientId: "cid",
      clientSecret: SECRET,
      refreshToken: "procore-refresh-token-value",
      companyId: "77",
    }, env);
    const pulled = await pullConnection(q, owner, "procore", { fetchImpl, env });
    const jobs = pulled.batches.find((batch) => batch.kind === "jobs");
    const codes = pulled.batches.find((batch) => batch.kind === "cost_codes");
    assert.ok(jobs && codes);
    await commitShared(q, owner, jobs.id);
    assert.equal((await previewShared(q, owner, codes.id)).counts.error, 0);
    await commitShared(q, owner, codes.id);
    for (const url of calls) {
      assertPublicUrl(url, PROCORE_ALLOW);
      assert.equal(url.includes(SECRET), false);
    }
    assert.equal(calls.some((url) => /dmsa|marketplace|partner/i.test(url)), false);
    const job = (await q<{ source_format: string }>(`select source_format from field_jobs where shop_id = 'doug' and number = '000010-2026'`))[0];
    assert.equal(job.source_format, "procore");
    assert.equal(isAiExcluded(job), false);
    const code = (await q<{ source_format: string }>(
      `select c.source_format from job_cost_codes c join field_jobs j on j.id = c.field_job_id where j.number = '000010-2026'`,
    ))[0];
    assert.equal(code.source_format, "procore");
    assert.equal(isAiExcluded(code), false);
  });
});