import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "./accounting-core.ts";
import { isAiExcluded } from "./ai-exclude.ts";
import { registerConnector, connectorFor } from "./connectors/registry.ts";
import {
  assertPublicUrl,
  disconnectConnection,
  listConnections,
  pullConnection,
  publicFetch,
  saveConnection,
} from "./import-connect-core.ts";
import { openSecret } from "./system-mail-secret.ts";
import { commitShared } from "./shared-import-core.ts";
import type { ImportActor } from "./shared-import-meta.ts";

const owner: ImportActor = { userId: "doug", shopId: "doug", role: "owner", isOwner: true };
const estimator: ImportActor = { userId: "ed", shopId: "doug", role: "estimator", isOwner: false };
const other: ImportActor = { userId: "zed", shopId: "zed", role: "owner", isOwner: true };
const env = { BETTER_AUTH_SECRET: "crok-test-secret-key-0123456789" };
const SECRET = "super-secret-token-value";
const allow = { hosts: ["example.com"], paths: ["/public"] };

registerConnector({
  id: "qbo",
  label: "QuickBooks Online",
  allow,
  fields: [
    { key: "clientId", label: "Client ID", secret: false },
    { key: "clientSecret", label: "Client secret", secret: true },
  ],
  pull: async (creds, fetchImpl) => {
    await publicFetch("https://example.com/public", allow, { headers: { Authorization: `Bearer ${creds.clientSecret}` } }, fetchImpl);
    return [{ kind: "crm_companies", filename: "qbo-customers.csv", csv: "Company,Phone\nNorthwind,555\n", sourceFormat: "qbo" }];
  },
});

const okFetch: typeof fetch = async () => new Response("{}", { status: 200 });

describe("live connection guard", () => {
  it("refuses partner-only and non-public addresses", () => {
    assert.doesNotThrow(() => assertPublicUrl("https://example.com/public", allow));
    assert.throws(() => assertPublicUrl("https://partner.intuit.com/v1/apps", allow), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://example.com/public/payments/charges", allow), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://example.com/public/partners", allow), /Partner-only/);
    assert.throws(() => assertPublicUrl("https://payroll.xero.com/api.xro", allow), /Partner-only/);
    assert.throws(() => assertPublicUrl("http://example.com/public", allow), /https/);
    assert.throws(() => assertPublicUrl("https://evil.example/public", allow), /public connector list/);
  });
});

describe("live connections (PGLite)", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await q(`insert into acct_customers (shop_id, name) values ('doug', 'Acme')`);
  });

  it("keeps new shop formats off the accounting books", async () => {
    assert.equal((await q<{ ok: boolean }>(`select crok_source_format_ok('qbtime') as ok`))[0].ok, true);
    await q(`insert into shop_import_batches (shop_id, kind, source_format) values ('doug', 'jobs', 'procore')`);
    await assert.rejects(q(`update acct_customers set source_format = 'qbtime' where shop_id = 'doug'`));
  });

  it("stays off until credentials are saved, and never returns the secret", async () => {
    await assert.rejects(saveConnection(q, estimator, "qbo", { clientId: "id", clientSecret: SECRET }, env), /Owner or Admin/);
    await assert.rejects(pullConnection(q, owner, "qbo", { fetchImpl: okFetch, env }), /off/);
    await assert.rejects(saveConnection(q, owner, "qbo", { clientId: "id", clientSecret: "" }, env), /Enter Client secret/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_connections`))[0].n, 0);

    await saveConnection(q, owner, "qbo", { clientId: "id", clientSecret: SECRET }, env);
    const stored = (await q<{ secrets_sealed: string; enabled: boolean }>(
      `select secrets_sealed, enabled from shop_import_connections where shop_id = 'doug' and provider = 'qbo'`,
    ))[0];
    assert.equal(stored.enabled, true);
    assert.equal(stored.secrets_sealed.includes(SECRET), false);
    assert.match(stored.secrets_sealed, /^v1\./);

    const status = await listConnections(q, owner);
    const json = JSON.stringify(status);
    assert.equal(json.includes(SECRET), false);
    assert.equal(json.includes("v1."), false);
    assert.equal(json.includes("secrets_sealed"), false);
    assert.equal(status[0].provider, "qbo");
    assert.equal(status[0].enabled, true);
    assert.equal(status[0].fields.find((field) => field.key === "clientSecret")?.secret, true);

    const foreign = await listConnections(q, other);
    assert.equal(foreign[0].enabled, false);
    assert.equal(foreign[0].configured, false);
    await assert.rejects(pullConnection(q, other, "qbo", { fetchImpl: okFetch, env }), /off/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_connections where shop_id = 'zed'`))[0].n, 0);
  });

  it("pulls into the shared importer and leaves the secret out of errors", async () => {
    const pulled = await pullConnection(q, owner, "qbo", { fetchImpl: okFetch, env });
    assert.equal(pulled.batches.length, 1);
    await commitShared(q, owner, pulled.batches[0].id);
    const row = (await q<{ name: string; source_format: string }>(`select name, source_format from crm_accounts where shop_id = 'doug' and name = 'Northwind'`))[0];
    assert.equal(row.source_format, "qbo");
    assert.equal(isAiExcluded(row), false);

    const good = connectorFor("qbo");
    registerConnector({
      ...good,
      pull: async (creds) => {
        throw new Error(`nope ${creds.clientSecret}`);
      },
    });
    await assert.rejects(pullConnection(q, owner, "qbo", { fetchImpl: okFetch, env }), /nope •••/);
    const last = (await q<{ last_error: string }>(`select last_error from shop_import_connections where shop_id = 'doug'`))[0];
    assert.equal(last.last_error.includes(SECRET), false);
    assert.match(last.last_error, /nope •••/);
    registerConnector(good);
  });

  it("disconnects a saved connection and keeps a rotated refresh token", async () => {
    await assert.rejects(disconnectConnection(q, estimator, "qbo"), /Owner or Admin/);
    await assert.rejects(disconnectConnection(q, owner, "nope"), /not installed/);
    await disconnectConnection(q, owner, "qbo");
    const off = (await q<{ enabled: boolean; secrets_sealed: string }>(
      `select enabled, secrets_sealed from shop_import_connections where shop_id = 'doug' and provider = 'qbo'`,
    ))[0];
    assert.equal(off.enabled, false);
    assert.equal(off.secrets_sealed, "");
    const status = await listConnections(q, owner);
    assert.equal(status[0].enabled, false);
    assert.equal(status[0].configured, false);
    await assert.rejects(pullConnection(q, owner, "qbo", { fetchImpl: okFetch, env }), /off/);

    const good = connectorFor("qbo");
    registerConnector({
      ...good,
      fields: [...good.fields, { key: "refreshToken", label: "Refresh token", secret: true }],
      pull: async (creds) => {
        creds.refreshToken = "rotated-refresh-token";
        return [{ kind: "crm_companies", filename: "qbo-customers.csv", csv: "Company,Phone\nRotated Co,555\n", sourceFormat: "qbo" }];
      },
    });
    await saveConnection(q, owner, "qbo", { clientId: "id", clientSecret: SECRET, refreshToken: "old-refresh-token" }, env);
    await pullConnection(q, owner, "qbo", { fetchImpl: okFetch, env });
    const sealed = (await q<{ secrets_sealed: string }>(
      `select secrets_sealed from shop_import_connections where shop_id = 'doug' and provider = 'qbo'`,
    ))[0].secrets_sealed;
    assert.equal(sealed.includes("rotated-refresh-token"), false);
    assert.equal((JSON.parse(openSecret(sealed, env)) as { refreshToken: string }).refreshToken, "rotated-refresh-token");

    registerConnector({
      ...connectorFor("qbo"),
      pull: async (creds) => {
        creds.refreshToken = "kept-after-failure";
        throw new Error("later failure");
      },
    });
    await assert.rejects(pullConnection(q, owner, "qbo", { fetchImpl: okFetch, env }), /later failure/);
    const afterFail = (await q<{ secrets_sealed: string }>(
      `select secrets_sealed from shop_import_connections where shop_id = 'doug' and provider = 'qbo'`,
    ))[0].secrets_sealed;
    assert.equal((JSON.parse(openSecret(afterFail, env)) as { refreshToken: string }).refreshToken, "kept-after-failure");
    registerConnector(good);
  });
});

describe("live connection screen", () => {
  it("shows one step at a time and keeps Pull off the save bar", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "components", "import-connections.tsx"), "utf8");
    for (const step of ["list", "credentials", "pulled"]) {
      assert.match(src, new RegExp(`data-testid="import-live-${step}"`));
      assert.match(src, new RegExp(`step === "${step}"`));
    }
    assert.match(src, /StickySaveBar/);
    assert.match(src, /field\.secret \? \(/);
    assert.match(src, /<PasswordInput/);
    assert.match(src, /type="text"/);
    assert.doesNotMatch(src, /type="password"/);
    assert.doesNotMatch(src, /type=\{field\.secret \? "password"/);
    assert.match(src, /Pulling…/);
    assert.match(src, /"Pull"/);
    assert.match(src, /"Disconnect"/);
    assert.match(src, /Disconnecting…/);
    assert.doesNotMatch(src, /saveLabel="Pull"/);
    assert.doesNotMatch(src, /secrets_sealed/);
  });

  it("every live connection server function is signed in and checks Owner or Admin", () => {
    const src = readFileSync(join(import.meta.dirname, "import-connect.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.deepEqual(fns, ["getImportConnections", "saveImportConnection", "disconnectImportConnection", "pullImportConnection"]);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /actorFor\(context\.userId\)/, `${fn} needs the Owner or Admin check`);
    }
    assert.doesNotMatch(src, /secrets_sealed/);
  });
});
