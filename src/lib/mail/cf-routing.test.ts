import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deleteRoutingRule, ensureRoutingRule, readRoutingConfig, type RoutingConfig } from "./cf-routing.ts";

type Call = { url: string; method: string; body?: unknown; auth?: string };
function mockCf(rules: { id: string; matchers: unknown[] }[], opts: { failPost?: boolean } = {}) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: (init?.headers as Record<string, string>)?.authorization });
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
    if (method === "GET") return json(200, { success: true, result: rules, result_info: { total_pages: 1 } });
    if (method === "POST") return opts.failPost ? json(403, { success: false }) : json(200, { success: true, result: { id: "new" } });
    if (method === "DELETE") return json(200, { success: true });
    return json(405, {});
  };
  return { calls, fetch };
}
const logs: string[] = [];
const log = { warn: (m: string) => void logs.push(m) };
const cfg = (fetch: RoutingConfig["fetch"]): RoutingConfig => ({ token: "tok", zoneId: "zone1", worker: "crok-mail-inbound", fetch });
const lit = (id: string, value: string) => ({ id, matchers: [{ type: "literal", field: "to", value }] });

describe("Cloudflare Email Routing rules", () => {
  it("reads config only when both env vars are set", () => {
    assert.equal(readRoutingConfig({}), null);
    assert.equal(readRoutingConfig({ MAIL_CF_API_TOKEN: "t" }), null);
    assert.deepEqual(readRoutingConfig({ MAIL_CF_API_TOKEN: "t", MAIL_CF_ZONE_ID: "z" }), { token: "t", zoneId: "z", worker: "crok-mail-inbound" });
  });
  it("creates a literal to -> worker rule", async () => {
    const m = mockCf([lit("r1", "admin@lab.crok.us.com")]);
    assert.equal(await ensureRoutingRule(cfg(m.fetch), "Jane.Doe@Lab.Crok.US.com", log), "created");
    const post = m.calls.find((c) => c.method === "POST")!;
    assert.equal(post.url, "https://api.cloudflare.com/client/v4/zones/zone1/email/routing/rules");
    assert.equal(post.auth, "Bearer tok");
    assert.deepEqual((post.body as { matchers: unknown }).matchers, [{ type: "literal", field: "to", value: "jane.doe@lab.crok.us.com" }]);
    assert.deepEqual((post.body as { actions: unknown }).actions, [{ type: "worker", value: ["crok-mail-inbound"] }]);
  });
  it("is idempotent", async () => {
    const m = mockCf([lit("r1", "jane@lab.crok.us.com")]);
    assert.equal(await ensureRoutingRule(cfg(m.fetch), "jane@lab.crok.us.com", log), "exists");
    assert.equal(m.calls.filter((c) => c.method === "POST").length, 0);
  });
  it("skips with a warning when unconfigured, and never throws on API errors", async () => {
    logs.length = 0;
    assert.equal(await ensureRoutingRule(null, "a@lab.crok.us.com", log), "skipped");
    assert.match(logs[0], /MAIL_CF_API_TOKEN/);
    assert.equal(await deleteRoutingRule(null, "a@lab.crok.us.com", log), "skipped");
    const m = mockCf([], { failPost: true });
    assert.equal(await ensureRoutingRule(cfg(m.fetch), "a@lab.crok.us.com", log), "failed");
    const boom = async () => { throw new Error("network down"); };
    assert.equal(await ensureRoutingRule(cfg(boom), "a@lab.crok.us.com", log), "failed");
    assert.equal(await deleteRoutingRule(cfg(boom), "a@lab.crok.us.com", log), "failed");
  });
  it("deletes only the mailbox's own rule", async () => {
    const m = mockCf([lit("r1", "admin@lab.crok.us.com"), lit("r2", "jane@lab.crok.us.com")]);
    assert.equal(await deleteRoutingRule(cfg(m.fetch), "jane@lab.crok.us.com", log), "deleted");
    const dels = m.calls.filter((c) => c.method === "DELETE");
    assert.deepEqual(dels.map((d) => d.url), ["https://api.cloudflare.com/client/v4/zones/zone1/email/routing/rules/r2"]);
    assert.equal(await deleteRoutingRule(cfg(mockCf([]).fetch), "jane@lab.crok.us.com", log), "missing");
  });
});
