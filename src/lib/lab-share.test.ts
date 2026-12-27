import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  LAB_SHARE_DEFAULT_HOURS,
  LAB_SHARE_RATE_LIMIT,
  createShare,
  hashShareToken,
  isShareToken,
  listShares,
  newShareToken,
  parseSharePath,
  revokeShare,
  serveShare,
  type ShareStore,
  type ShareVisit,
} from "./lab-share-core.ts";
import { LAB_VARIANTS, labKeyFromBundlePath, type LabFiles } from "./lab-sites-core.ts";

process.env.CROK_ADMIN_EMAIL = "owner@example.com";
const OWNER_EMAIL = "owner@example.com";

const root = join(import.meta.dirname, "..", "..");

/** The real bundled sites, the way the build inlines them. All three variants, so scope can be tested. */
function diskFiles(): LabFiles {
  const files: LabFiles = {};
  for (const v of LAB_VARIANTS) {
    const walk = (dir: string) => {
      for (const e of readdirSync(join(root, "lab-sites", dir), { withFileTypes: true })) {
        const rel = dir + "/" + e.name;
        if (e.isDirectory()) walk(rel);
        else files[labKeyFromBundlePath("/lab-sites/" + rel)] = async () => readFileSync(join(root, "lab-sites", rel), "utf8");
      }
    };
    walk(v.id);
  }
  return files;
}
const FILES = diskFiles();

type Row = { id: string; tokenHash: string; label: string; createdBy: string; createdAt: Date; expiresAt: Date; revokedAt: Date | null };

/** In-memory ShareStore. Keeps exactly what the real one would: the hash, never the token. */
function memoryStore() {
  const rows: Row[] = [];
  const visits: ShareVisit[] = [];
  const calls = { find: 0 };
  const store: ShareStore = {
    async find(hash) {
      calls.find += 1;
      const r = rows.find((x) => x.tokenHash === hash);
      return r ? { id: r.id, expiresAt: r.expiresAt, revokedAt: r.revokedAt } : null;
    },
    async visit(v) {
      visits.push(v);
    },
    async create(row) {
      const made = { id: String(rows.length + 1), createdAt: new Date("2026-12-14T20:00:00Z") };
      rows.push({ ...row, ...made, revokedAt: null });
      return made;
    },
    async list() {
      return rows.map((r) => ({ ...r, lastVisitAt: null, visits: visits.filter((v) => v.linkId === r.id && v.outcome === "ok").length }));
    },
    async revoke(id, at) {
      const r = rows.find((x) => x.id === id);
      if (!r) return false;
      r.revokedAt ??= at;
      return true;
    },
  };
  return { store, rows, visits, calls };
}

const NOW = new Date("2026-12-14T20:00:00Z");

async function setup() {
  const m = memoryStore();
  const made = await createShare(m.store, OWNER_EMAIL, { label: "Northline" }, NOW);
  assert.ok(made.ok);
  const token = made.data.token;
  const get = (rest: string, over: { now?: Date; method?: string; ip?: string; rate?: Map<string, number[]> } = {}) =>
    serveShare({
      method: over.method ?? "GET",
      pathname: "/share/lab/" + token + "/" + rest,
      ip: over.ip ?? "203.0.113.9",
      userAgent: "TestAgent/1.0",
      now: over.now ?? NOW,
      files: FILES,
      store: m.store,
      rate: over.rate ?? new Map(),
    });
  return { m, token, made: made.data, get };
}

const text = (b: unknown) => (typeof b === "string" ? b : "");

describe("share link: token and storage", () => {
  it("is 256 random bits, and only its hash is stored", async () => {
    const { m, token } = await setup();
    assert.equal(token.length, 43, "32 bytes in base64url");
    assert.ok(isShareToken(token));
    assert.notEqual(newShareToken(), newShareToken());
    assert.match(m.rows[0]!.tokenHash, /^[0-9a-f]{64}$/);
    assert.equal(m.rows[0]!.tokenHash, hashShareToken(token));
    assert.doesNotMatch(JSON.stringify(m.rows), new RegExp(token));
    assert.ok(!isShareToken("short") && !isShareToken(token + "x") && !isShareToken("a/b" + token.slice(3)));
  });

  it("the migration stores a hash column and no token column", () => {
    const sql = readFileSync(join(root, "migrations", "0277_lab_share_links.sql"), "utf8");
    assert.match(sql, /token_hash text not null unique/);
    assert.doesNotMatch(sql, /\n\s+token text/);
    assert.match(sql, /expires_at timestamptz not null/, "expiry is always set");
    assert.match(sql, /force row level security/);
  });

  it("defaults to seven days and takes an explicit expiry", async () => {
    const m = memoryStore();
    const a = await createShare(m.store, OWNER_EMAIL, {}, NOW);
    assert.ok(a.ok);
    assert.equal(LAB_SHARE_DEFAULT_HOURS, 168);
    assert.equal(a.data.expiresAt, new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
    const b = await createShare(m.store, OWNER_EMAIL, { hours: 24 }, NOW);
    assert.ok(b.ok);
    assert.equal(b.data.expiresAt, new Date(NOW.getTime() + 86_400_000).toISOString());
    for (const bad of [0, -5, 24 * 91, Number.NaN, "x"]) {
      const r = await createShare(m.store, OWNER_EMAIL, { hours: bad }, NOW);
      assert.equal(r.ok, false, String(bad));
      assert.equal(r.status, 400);
    }
  });
});

describe("share link: owner only", () => {
  it("answers 403 to anyone but the software owner for create, list and revoke", async () => {
    const m = memoryStore();
    for (const who of ["someone@example.com", "", null, undefined, "owner@example.com.evil.example"]) {
      const c = await createShare(m.store, who, { label: "x" }, NOW);
      const l = await listShares(m.store, who, NOW);
      const v = await revokeShare(m.store, who, "1", NOW);
      assert.equal(c.status, 403, String(who));
      assert.equal(l.status, 403);
      assert.equal(v.status, 403);
    }
    assert.equal(m.rows.length, 0, "nothing was created");
  });

  it("lets the owner create, list and revoke, with a trimmed address", async () => {
    const m = memoryStore();
    const made = await createShare(m.store, " " + OWNER_EMAIL.toUpperCase() + " ", { label: "Northline" }, NOW);
    assert.ok(made.ok);
    const list = await listShares(m.store, OWNER_EMAIL, NOW);
    assert.ok(list.ok);
    assert.equal(list.data[0]!.status, "active");
    assert.equal(list.data[0]!.label, "Northline");
    assert.doesNotMatch(JSON.stringify(list.data), new RegExp(made.data.token), "the list never shows a token");
    const rv = await revokeShare(m.store, OWNER_EMAIL, made.data.id, NOW);
    assert.ok(rv.ok);
    const after = await listShares(m.store, OWNER_EMAIL, NOW);
    assert.ok(after.ok);
    assert.equal(after.data[0]!.status, "revoked");
    assert.equal((await revokeShare(m.store, OWNER_EMAIL, "999", NOW)).status, 404);
    assert.equal((await revokeShare(m.store, OWNER_EMAIL, "1; drop table", NOW)).status, 400);
  });
});

describe("share link: scope", () => {
  it("opens the Northline v2 home and its assets read-only, with no session, no cookie, noindex and no referrer", async () => {
    const { get } = await setup();
    const home = await get("");
    assert.equal(home?.status, 200);
    assert.match(home!.headers["content-type"]!, /text\/html/);
    assert.equal(home!.headers["x-robots-tag"], "noindex, nofollow");
    assert.equal(home!.headers["referrer-policy"], "no-referrer");
    assert.equal(home!.headers["cache-control"], "private, no-store");
    assert.equal(home!.headers["set-cookie"], undefined);
    assert.match(home!.headers["content-security-policy"]!, /form-action 'none'/);
    assert.match(text(home!.body), /<meta name="robots" content="noindex/);
    const css = text(home!.body).match(/href="(\/share\/lab\/[^"]+\.css)"/);
    if (css) assert.equal((await get(css[1]!.split("/").slice(4).join("/")))?.status, 200);
    const img = await get("img/hero-1280.webp");
    assert.equal(img?.status, 200);
    assert.equal(img!.headers["content-type"], "image/webp");
    assert.ok(img!.body instanceof Uint8Array);
  });

  it("every v2 page works under the link: links stay inside it and the owner-only Current switch is gone", async () => {
    const { get, token } = await setup();
    const pages = Object.keys(FILES).filter((k) => k.startsWith("concept/") && k.endsWith(".html"));
    assert.ok(pages.length >= 19);
    for (const key of pages) {
      const r = await get(key.slice("concept/".length));
      assert.equal(r?.status, 200, key);
      const body = text(r!.body);
      assert.doesNotMatch(body, /\/lab\/sites\//, key + " still points into the owner-only lab");
      assert.doesNotMatch(body, /lab-switch/, key);
      assert.match(body, /<meta name="robots" content="noindex/, key);
      for (const m of body.matchAll(/(?:href|src)="(\/[^"]*)"/g)) {
        const url = m[1]!;
        if (url.startsWith("//")) continue;
        assert.ok(url.startsWith("/share/lab/" + token + "/"), key + " links outside the share: " + url);
      }
    }
  });

  it("reaches no other lab site and cannot walk out of concept", async () => {
    const { get, token } = await setup();
    const paths = [
      "../sample/index.html",
      "../preview/index.html",
      "%2e%2e/sample/index.html",
      "%2E%2E%2Fpreview%2Findex.html",
      "..%2fsample%2findex.html",
      "..\\sample\\index.html",
      "img/../../sample/index.html",
      "sample/index.html",
      "preview/index.html",
      "preview/replacements.json",
      ".hidden",
      "%00",
      "index.html%00.png",
      "icons/",
    ];
    for (const p of paths) {
      const r = await get(p);
      assert.equal(r?.status, 404, p);
      assert.doesNotMatch(text(r!.body), /Sample Controls|replacements|<html/i, p);
    }
    // A request that names another lab page under the same prefix is still only looked up inside concept.
    const r = await serveShare({
      method: "GET",
      pathname: "/share/lab/" + token + "/../../sites/sample/index.html",
      ip: "1.1.1.1",
      userAgent: "",
      now: NOW,
      files: FILES,
      store: (await setup()).m.store,
      rate: new Map(),
    });
    assert.notEqual(r?.status, 200);
  });

  it("is not a way into the app: other methods, other prefixes and the bare prefix", async () => {
    const { get, m } = await setup();
    assert.equal((await get("", { method: "POST" }))?.status, 405);
    assert.equal((await get("", { method: "DELETE" }))?.status, 405);
    const head = await get("", { method: "HEAD" });
    assert.equal(head?.status, 200);
    assert.equal(head!.body, null);
    const input = { method: "GET", ip: "1.1.1.1", userAgent: "", now: NOW, files: FILES, store: m.store, rate: new Map() };
    assert.equal(await serveShare({ ...input, pathname: "/lab/sites/concept/" }), null, "the owner path is not handled here");
    assert.equal(await serveShare({ ...input, pathname: "/api/health" }), null);
    assert.equal(await serveShare({ ...input, pathname: "/sharelab/x" }), null);
    assert.equal((await serveShare({ ...input, pathname: "/share/lab" }))?.status, 404);
    assert.equal((await serveShare({ ...input, pathname: "/share/lab/" }))?.status, 404);
    assert.deepEqual(parseSharePath("/share/lab/abc/x/y"), { token: "abc", rest: "x/y" });
    assert.equal(parseSharePath("/lab/sites/concept/"), null);
  });

  it("sends a directory without its slash to the same directory inside the link", async () => {
    const { get, token } = await setup();
    const r = await get("services");
    assert.equal(r?.status, 302);
    assert.equal(r!.headers.location, "/share/lab/" + token + "/services/");
  });
});

describe("share link: expiry, revocation, unknown", () => {
  it("expires exactly at the set time", async () => {
    const { get, made } = await setup();
    const at = new Date(made.expiresAt);
    assert.equal((await get("", { now: new Date(at.getTime() - 1000) }))?.status, 200);
    assert.equal((await get("", { now: at }))?.status, 410);
    assert.equal((await get("", { now: new Date(at.getTime() + 86_400_000) }))?.status, 410);
    assert.equal((await get("img/hero-1280.webp", { now: at }))?.status, 410, "assets stop too");
  });

  it("stops working the moment it is revoked", async () => {
    const { get, m, made } = await setup();
    assert.equal((await get(""))?.status, 200);
    await revokeShare(m.store, OWNER_EMAIL, made.id, NOW);
    const r = await get("");
    assert.equal(r?.status, 410);
    assert.doesNotMatch(text(r!.body), /<html/i);
    assert.equal((await get("about/"))?.status, 410);
  });

  it("answers 404 for an unknown or malformed token, and a malformed one never reaches the store", async () => {
    const { m } = await setup();
    const base = { method: "GET", ip: "1.1.1.1", userAgent: "", now: NOW, files: FILES, store: m.store };
    const before = m.calls.find;
    for (const t of ["", "abc", "x".repeat(44), "../etc/passwd", "a b".padEnd(43, "c")]) {
      assert.equal((await serveShare({ ...base, pathname: "/share/lab/" + t + "/", rate: new Map() }))?.status, 404, t);
    }
    assert.equal(m.calls.find, before, "no lookup for a token that cannot be real");
    const guess = newShareToken();
    assert.equal((await serveShare({ ...base, pathname: "/share/lab/" + guess + "/", rate: new Map() }))?.status, 404);
  });
});

describe("share link: visits and rate limit", () => {
  it("logs every page visit with time, address and agent, and never the token", async () => {
    const { get, m, token, made } = await setup();
    await get("", { ip: "198.51.100.7" });
    await get("img/hero-1280.webp");
    await get("nope/");
    assert.equal(m.visits.length, 2, "the page and the miss; static assets are not page visits");
    const [ok, miss] = m.visits;
    assert.equal(ok!.outcome, "ok");
    assert.equal(ok!.linkId, made.id);
    assert.equal(ok!.ip, "198.51.100.7");
    assert.equal(ok!.userAgent, "TestAgent/1.0");
    assert.equal(ok!.at.getTime(), NOW.getTime());
    assert.equal(miss!.outcome, "bad_path");
    assert.doesNotMatch(JSON.stringify(m.visits), new RegExp(token));
    await revokeShare(m.store, OWNER_EMAIL, made.id, NOW);
    await get("");
    assert.equal(m.visits.at(-1)!.outcome, "revoked");
    await serveShare({ method: "GET", pathname: "/share/lab/" + newShareToken() + "/", ip: "9.9.9.9", userAgent: "", now: NOW, files: FILES, store: m.store, rate: new Map() });
    assert.equal(m.visits.at(-1)!.outcome, "unknown");
  });

  it("limits lookups per address and says when to retry", async () => {
    const { get } = await setup();
    const rate = new Map<string, number[]>();
    for (let i = 0; i < LAB_SHARE_RATE_LIMIT; i += 1) assert.equal((await get("", { rate, ip: "203.0.113.50" }))?.status, 200);
    const blocked = await get("", { rate, ip: "203.0.113.50" });
    assert.equal(blocked?.status, 429);
    assert.ok(Number(blocked!.headers["retry-after"]) >= 1);
    assert.equal((await get("", { rate, ip: "203.0.113.51" }))?.status, 200, "another address is unaffected");
    assert.equal((await get("", { rate, ip: "203.0.113.50", now: new Date(NOW.getTime() + 61_000) }))?.status, 200, "the window slides");
  });
});

describe("share link: wiring", () => {
  it("the route is a middleware that reads no session or cookie, and sorts before the gates", () => {
    const src = readFileSync(join(root, "server/middleware/crok-lab-share.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(src, /getSession|cookie|auth\/server|authMiddleware/i);
    const names = readdirSync(join(root, "server/middleware")).sort();
    const at = (n: string) => names.indexOf(n);
    assert.ok(at("crok-lab-share.ts") > at("crok-careers.ts"));
    assert.ok(at("crok-lab-share.ts") < at("crok-lab-sites-gate.ts"));
    assert.ok(at("crok-lab-share.ts") < at("crok-remote-gate.ts"));
  });

  it("management goes through the owner-checked server functions only", () => {
    const fns = readFileSync(join(root, "src/lib/lab-sites.ts"), "utf8");
    for (const name of ["labShareList", "labShareCreate", "labShareRevoke"]) {
      const at = fns.indexOf("export const " + name);
      assert.ok(at > 0, name);
      assert.match(fns.slice(at, at + 200), /middleware\(\[authMiddleware\]\)/, name);
    }
    assert.match(fns, /Forbidden \(403\)/);
  });
});
