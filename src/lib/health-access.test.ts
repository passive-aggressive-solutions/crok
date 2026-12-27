import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canSeeInstallOps } from "./install-ops.ts";
import { healthDetailAllowed, healthDetailBody, healthResponse, type HealthCaller } from "./health-access.ts";
import { deniedResponse } from "./route-guards.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const OWNERS = ["doug@install.test"];

const detail = healthDetailBody({
  sha: "abc1234",
  buildTime: "2026-10-21T00:00:00.000Z",
  crokLan: "http://" + ["192", "168", "15", "122"].join("."),
  tokenSet: true,
  modalixReceipts: "live",
});

async function json(response: Response) {
  return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control"), auth: response.headers.get("www-authenticate") };
}

describe("GET /api/health detail", () => {
  const caller = (installOps: boolean): HealthCaller => ({ via: "session", installOps });

  it("gives the install owner and that shop's admin the device payload", async () => {
    const owner = canSeeInstallOps({ email: "Doug@install.test", ownerEmails: OWNERS });
    const admin = canSeeInstallOps({
      email: "ada@install.test",
      ownerEmails: OWNERS,
      seats: [{ role: "admin", installShop: true }],
    });
    assert.equal(owner, true);
    assert.equal(admin, true);
    assert.equal(healthDetailAllowed(caller(owner)), true);
    assert.equal(healthDetailAllowed({ via: "device" }), true);
    const ownerRes = await json(healthResponse(caller(true), detail));
    const deviceRes = await json(healthResponse({ via: "device" }, detail));
    assert.equal(ownerRes.status, 200);
    assert.deepEqual(ownerRes.body, deviceRes.body);
    assert.equal(ownerRes.body.crokLan, "http://" + ["192", "168", "15", "122"].join("."));
    assert.deepEqual(ownerRes.body.version, { sha: "abc1234", buildTime: "2026-10-21T00:00:00.000Z" });
    assert.ok(ownerRes.body.ingest.includes("/api/ingest"));
    assert.equal(ownerRes.body.tokenSet, true);
    assert.equal(ownerRes.cache, "no-store");
  });

  it("gives an outside admin, an employee, and a signed-out caller the same refusal", async () => {
    const outside = canSeeInstallOps({
      email: "out@other.test",
      ownerEmails: OWNERS,
      seats: [{ role: "admin", installShop: false }],
    });
    const employee = canSeeInstallOps({
      email: "emp@install.test",
      ownerEmails: OWNERS,
      seats: [{ role: "viewer", installShop: true }],
    });
    assert.equal(outside, false, "other-shop admin");
    assert.equal(employee, false, "employee");
    assert.equal(healthDetailAllowed(caller(outside)), false);
    assert.equal(healthDetailAllowed(caller(employee)), false);
    assert.equal(healthDetailAllowed({ via: "signed-out" }), false);
    const signedOut = await json(deniedResponse(401));
    const outsideRes = await json(healthResponse(caller(false), detail));
    const employeeRes = await json(healthResponse({ via: "signed-out" }, detail));
    assert.deepEqual(outsideRes, signedOut);
    assert.deepEqual(employeeRes, signedOut);
    assert.equal(signedOut.status, 401);
    assert.deepEqual(signedOut.body, { error: "unauthorized" });
    assert.equal(JSON.stringify(signedOut.body).includes("192.168"), false);
    assert.equal(JSON.stringify(signedOut.body).includes("tokenSet"), false);
  });

  it("keeps the device token on the full payload even when that caller is not an install admin", () => {
    assert.equal(healthDetailAllowed({ via: "device" }), true);
  });
});

describe("health route wiring", () => {
  const src = read("src/routes/api/health.ts");

  it("checks Diagnostics access only for a session, and still accepts the device token", () => {
    assert.match(src, /deviceTokenOk: ingestTokenOk/);
    assert.match(src, /healthResponse\(/);
    assert.match(src, /healthDetailBody\(/);
    const handler = src.slice(src.indexOf("GET: async"));
    const deviceBranch = handler.indexOf('gate.via === "device"');
    const sessionCheck = handler.indexOf("sessionInstallOps(");
    assert.ok(deviceBranch >= 0 && sessionCheck > deviceBranch, "the device branch does not call the session gate");
    const helper = src.slice(src.indexOf("async function sessionInstallOps"));
    assert.match(helper, /assertInstallOps\(/);
    assert.match(helper, /INSTALL_OPS_DENIED/);
    assert.doesNotMatch(src, /sessionAllowed/);
  });

  it("does not change the deploy health wait or the device token docs", () => {
    const update = read("packaging/lib/update.sh");
    assert.match(update, /\/login/);
    assert.match(update, /X-CROK-Ingress/);
    assert.match(update, /CROK_INGRESS_SECRET/);
    assert.doesNotMatch(update, /\/api\/health/);
    const workflow = read(".github/workflows/deploy-self-host.yml");
    assert.doesNotMatch(workflow, /\/api\/health/);
  });
});
