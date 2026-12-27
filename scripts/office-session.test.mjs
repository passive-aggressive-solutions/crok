import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import crypto from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const src = readFileSync(join(here, "office-session.js"), "utf8");

function loadSigner() {
  const req = createRequire(import.meta.url);
  const sandbox = {
    require: req,
    module: { exports: {} },
    exports: {},
    process,
    console,
    Buffer,
    URL,
    URLSearchParams,
    __filename: join(here, "office-session.js"),
    __dirname: here,
  };
  sandbox.exports = sandbox.module.exports;
  sandbox.require.main = { filename: "test" };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "office-session.js" });
  return sandbox.module.exports;
}

const signer = loadSigner();

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}
function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

test("office callers use /crok and the signer still accepts /boss", () => {
  const office = readFileSync(join(root, "src/lib/office.ts"), "utf8");
  const docs = readFileSync(join(root, "src/lib/office-docs.ts"), "utf8");
  assert.match(office, /\/crok\/session/);
  assert.doesNotMatch(office, /\/boss\/session/);
  assert.match(docs, /\/crok\/\$\{path\}/);
  assert.doesNotMatch(docs, /\/boss\//);
  assert.equal(signer.route("/crok/session"), "/session");
  assert.equal(signer.route("/boss/session"), "/session");
  assert.equal(signer.route("/crok/callback"), "/callback");
  assert.equal(signer.route("/boss/callback"), "/callback");
  assert.equal(signer.route("/crok/file/user/abcd"), "/file/user/abcd");
  assert.equal(signer.route("/boss/file/user/abcd"), "/file/user/abcd");
  assert.equal(signer.route("/crok/sample/word.docx"), "/sample/word.docx");
  assert.equal(signer.route("/boss/sample/word.docx"), "/sample/word.docx");
  assert.equal(signer.route("/crok/samples/new.xlsx"), "/samples/new.xlsx");
  assert.match(src, /Remove the \/boss alias after the next release/);
  assert.match(src, /\$\{ORIGIN\}\/crok\/callback/);
  assert.match(src, /\$\{ORIGIN\}\/crok\/file\//);
  assert.match(src, /\$\{ORIGIN\}\/crok\/sample\/\$\{kind\}\.\$\{SAMPLES\[kind\]\.fileType\}/);
  assert.match(src, /sampleUrl\(kind\)/);
  assert.doesNotMatch(src, /\$\{ORIGIN\}\/boss\//);
});

test("blank templates are a 10-minute signed /crok/sample URL", () => {
  const prev = process.env.OFFICE_TICKET_SECRET;
  const secret = "s".repeat(32);
  process.env.OFFICE_TICKET_SECRET = secret;
  let signed;
  try {
    signed = loadSigner();
  } finally {
    if (prev === undefined) delete process.env.OFFICE_TICKET_SECRET;
    else process.env.OFFICE_TICKET_SECRET = prev;
  }
  const handle = src.slice(src.indexOf("async function handle"), src.indexOf("function main"));
  const serve = src.slice(src.indexOf("async function serveSample"), src.indexOf("function callbackSig"));
  assert.match(handle, /p\.startsWith\("\/sample\/"\)/);
  assert.doesNotMatch(handle, /\/samples\//);
  assert.ok(handle.indexOf('"/sample/"') < handle.indexOf('"/file/"'));
  assert.ok(serve.indexOf("macOk") < serve.indexOf("fsp.stat"), "signature is checked before the file is read");
  assert.match(serve, /403/);
  assert.doesNotMatch(serve, /verifyTicket|ticketFrom|401/);
  assert.match(src, /nginx refuses \/crok\/samples\/ and \/boss\/samples\//);
  assert.match(src, /CROK_OFFICE_SAMPLES \|\| "\/opt\/crok-office-samples"/);
  assert.match(src, /crok-office-sample-v1/);
  assert.match(src, /sample1\|\$\{kind\}\|\$\{exp\}/);
  assert.doesNotMatch(src, /function configuredOrigins/);
  assert.doesNotMatch(src, /localhost:3000|localhost:8080|CROK_TRUSTED_ORIGINS|estimate\.crok\.us\.com/);
  assert.match(src, /https:\/\/crok\.us\.com/);
  assert.match(src, /https:\/\/staging\.crok\.us\.com/);
  const docs = readFileSync(join(root, "src/lib/office-docs.ts"), "utf8");
  const office = readFileSync(join(root, "src/lib/office.ts"), "utf8");
  // #67 moved the ticket into a local before the query string; either form attaches it.
  assert.match(docs, /ticket(:| =) await officeTicket/);
  assert.match(docs, /\/crok\/sample\//);
  assert.doesNotMatch(docs, /\/crok\/samples/);
  assert.doesNotMatch(docs, /\/boss\//);
  assert.match(office, /\/crok\/sample\//);
  assert.doesNotMatch(office, /\/crok\/samples/);

  const kind = "word";
  const exp = Math.floor(Date.now() / 1000) + 600;
  const sig = signed.sampleSig(kind, exp);
  assert.equal(sig, b64url(hmac(hmac(secret, "crok-office-sample-v1"), `sample1|${kind}|${exp}`)));
  assert.notEqual(signed.sampleSig("cell", exp), sig);
  const url = new URL(signed.sampleUrl(kind));
  assert.equal(`${url.origin}${url.pathname}`, "https://office.crok.us.com/crok/sample/word.docx");
  const mintedExp = Number(url.searchParams.get("exp"));
  const now = Math.floor(Date.now() / 1000);
  assert.ok(mintedExp >= now + 9 * 60 && mintedExp <= now + 11 * 60);
  assert.equal(url.searchParams.get("sig"), signed.sampleSig(kind, mintedExp));
  assert.equal(signed.route("/crok/samples/new.docx"), "/samples/new.docx");
  assert.equal(signed.route("/boss/samples/new.docx"), "/samples/new.docx");
});

test("new office links use crok tags and old tags still verify", () => {
  assert.equal(signer.FILE_LABEL, "crok-office-file-v1");
  assert.equal(signer.FILE_LABEL_OLD, "boss-office-file-v1");
  assert.equal(signer.CALLBACK_LABEL, "crok-office-callback-v1");
  assert.equal(signer.CALLBACK_LABEL_OLD, "boss-office-callback-v1");
  assert.match(src, /Remove the boss-office-\* tags after the next release/);
  const secret = "s".repeat(32);
  const message = "file2|user|abc|1|99";
  const fresh = b64url(hmac(hmac(secret, signer.FILE_LABEL), message));
  const old = b64url(hmac(hmac(secret, signer.FILE_LABEL_OLD), message));
  const keys = [hmac(secret, signer.FILE_LABEL), hmac(secret, signer.FILE_LABEL_OLD)];
  assert.equal(signer.macOk(keys, message, fresh), true);
  assert.equal(signer.macOk(keys, message, old), true);
  assert.equal(signer.macOk([keys[0]], message, old), false);
});

test("office env reads CROK_* first and warns once on the old name", () => {
  const warned = new Set();
  const lines = [];
  const log = (line) => lines.push(line);
  assert.equal(
    signer.readOfficeEnv("CROK_OFFICE_STORE", "BOSS_OFFICE_STORE", { CROK_OFFICE_STORE: "/var/lib/crok-cubby", BOSS_OFFICE_STORE: "/old" }, log, warned),
    "/var/lib/crok-cubby",
  );
  assert.deepEqual(lines, []);
  assert.equal(signer.readOfficeEnv("CROK_OFFICE_HOST", "BOSS_OFFICE_HOST", { BOSS_OFFICE_HOST: "10.1.1.8" }, log, warned), "10.1.1.8");
  assert.equal(signer.readOfficeEnv("CROK_OFFICE_HOST", "BOSS_OFFICE_HOST", { BOSS_OFFICE_HOST: "10.1.1.8" }, log, warned), "10.1.1.8");
  assert.deepEqual(lines, ["[crok] BOSS_OFFICE_HOST is a legacy name, rename to CROK_OFFICE_HOST"]);
  assert.equal(signer.readOfficeEnv("CROK_OFFICE_PORT", "BOSS_OFFICE_PORT", { CROK_OFFICE_PORT: "CHANGE_ME", BOSS_OFFICE_PORT: "8219" }, log, warned), "8219");
});

test("default store is /var/lib/crok-office unless only the old directory exists", () => {
  const none = () => false;
  const both = (p) => p === "/var/lib/crok-office" || p === "/var/lib/boss-office";
  const oldOnly = (p) => p === "/var/lib/boss-office";
  assert.equal(signer.defaultOfficeStore(none), "/var/lib/crok-office");
  assert.equal(signer.defaultOfficeStore(both), "/var/lib/crok-office");
  assert.equal(signer.defaultOfficeStore((p) => p === "/var/lib/crok-office"), "/var/lib/crok-office");
  assert.equal(signer.defaultOfficeStore(oldOnly), "/var/lib/boss-office");
});

test("office signer allows exactly crok.us.com and staging.crok.us.com", () => {
  assert.deepEqual([...signer.ALLOWED_ORIGINS], ["https://crok.us.com", "https://staging.crok.us.com"]);
  assert.equal(signer.originAllowed("https://crok.us.com"), true);
  assert.equal(signer.originAllowed("https://staging.crok.us.com"), true);
  for (const origin of [
    "https://estimate.crok.us.com",
    "http://localhost:3000",
    "http://localhost:8080",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:8080",
    "https://crok.us.com/",
    "https://crok.us.com.evil.example",
    "https://evil.crok.us.com",
    "https://notcrok.us.com",
    "http://crok.us.com",
    "https://Crok.us.com",
    "https://staging.crok.us.com.evil.example",
    "https://foo.staging.crok.us.com",
    "https://crok.us.com ",
    "",
    null,
    undefined,
  ]) {
    assert.equal(signer.originAllowed(origin), false, String(origin));
  }
  assert.doesNotMatch(src, /function configuredOrigins/);
  assert.doesNotMatch(src, /CROK_TRUSTED_ORIGINS/);
  assert.doesNotMatch(src, /CROK_PUBLIC_URL/);
  assert.doesNotMatch(src, /BETTER_AUTH_URL/);
  assert.doesNotMatch(src, /estimate\.crok\.us\.com/);
  assert.doesNotMatch(src, /localhost:3000/);
  assert.doesNotMatch(src, /localhost:8080/);
  assert.doesNotMatch(src, /\*\.crok/);
});

test("delete-forever requires a one-time permit and ignores a spoofed one", () => {
  const { mintCubbyPurgePermit, purgePermitOk } = createRequire(import.meta.url)("./cubby-purge-permit.cjs");
  const key = "k".repeat(32);
  const id = "ab".repeat(8);
  const uid = "ada";
  const permit = mintCubbyPurgePermit(key, uid, id, 1_700_000_000_000);
  assert.equal(purgePermitOk(permit, uid, id, key, 1_700_000_000_000).ok, true);
  assert.equal(purgePermitOk(permit, uid, "cd".repeat(8), key, 1_700_000_000_000).ok, false);
  assert.equal(purgePermitOk(permit, "bob", id, key, 1_700_000_000_000).ok, false);
  assert.equal(signer.purgePermitOk(permit, uid, id, key, 1_700_000_000_000).ok, true);
  assert.equal(signer.purgePermitOk("not-a-permit", uid, id, key, 1_700_000_000_000).ok, false);
  const http = src.slice(src.indexOf('if (action === "purge")'), src.indexOf("return send(res, req, 200, { file: publicDoc(await restoreDoc"));
  assert.ok(http.indexOf("purgePermitOk") < http.indexOf("purgeTrashed"));
  const timerAt = src.indexOf("async function purgeAll");
  const timer = src.slice(timerAt, src.indexOf("\nasync function ", timerAt + 10));
  assert.match(timer, /purgeTrashed\(uid, t, "system"\)/);
  assert.equal(timer.includes("purgePermitOk"), false);
});

test("document version bumps only when the stored bytes change", () => {
  assert.equal(signer.nextDocVersion(4, "close"), 4);
  assert.equal(signer.nextDocVersion(4, "forcesave"), 4);
  assert.equal(signer.nextDocVersion(4, "keep"), 4);
  assert.equal(signer.nextDocVersion(4, "save"), 5);
  assert.equal(signer.nextDocVersion(4, "rewrite"), 5);
  assert.equal(signer.docKey("ada", "ab".repeat(8), 4), `crok-ada-${"ab".repeat(8)}-v4`);
  const close = src.slice(src.indexOf("if (status === 4)"), src.indexOf("if (status === 3"));
  assert.doesNotMatch(close, /version \+ 1|nextDocVersion/);
  assert.match(src.slice(src.indexOf("async function restoreDoc"), src.indexOf("const PURGE_NONCE_RE")), /nextDocVersion\(t\.version, "rewrite"\)/);
  assert.match(src.slice(src.indexOf("async function storeResult"), src.indexOf("async function callback")), /status === 6 \? "forcesave"/);
  const rename = src.slice(src.indexOf('if (action === "rename")'), src.indexOf('if (action === "delete")'));
  assert.doesNotMatch(rename, /nextDocVersion|version \+ 1/);
  const move = src.slice(src.indexOf("// move"), src.indexOf("m = /^\\/cubby\\/trash"));
  assert.doesNotMatch(move, /nextDocVersion|version \+ 1/);
});

function officeTicket(secret, uid) {
  const exp = Math.floor(Date.now() / 1000) + 300;
  const body = Buffer.from(JSON.stringify({ uid, exp })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function callbackQuery(secret, uid, id, kind) {
  const key = hmac(secret, signer.CALLBACK_LABEL);
  const sig = b64url(hmac(key, `cb2|${uid}|${id}|${kind}`));
  return `/crok/callback?u=${encodeURIComponent(uid)}&d=${id}&k=${kind}&s=${encodeURIComponent(sig)}`;
}

function callSigner(live, { method, url, body, headers }) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = headers || { origin: "https://crok.us.com" };
    req.destroy = () => {};
    const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body);
    let armed = false;
    const orig = req.on.bind(req);
    req.on = (event, fn) => {
      const ret = orig(event, fn);
      if (!armed && event === "end") {
        armed = true;
        if (payload) req.emit("data", payload);
        req.emit("end");
      }
      return ret;
    };
    const res = {
      statusCode: 0,
      writeHead(code) {
        this.statusCode = code;
      },
      end(data) {
        const text = data == null ? "" : String(data);
        let parsed = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
        resolve({ status: this.statusCode, body: parsed });
      },
      destroy() {},
      headersSent: false,
    };
    Promise.resolve(live.handle(req, res)).catch(reject);
  });
}

test("open close open keeps the key; save, restore, and upload mint a new one; forcesave does not", async () => {
  const secret = "t".repeat(32);
  const jwt = "j".repeat(24);
  const dir = await mkdtemp(join(tmpdir(), "crok-office-key-"));
  const prev = {
    secret: process.env.OFFICE_TICKET_SECRET,
    store: process.env.CROK_OFFICE_STORE,
  };
  let live;
  process.env.OFFICE_TICKET_SECRET = secret;
  process.env.CROK_OFFICE_STORE = dir;
  try {
    live = loadSigner();
  } finally {
    if (prev.secret === undefined) delete process.env.OFFICE_TICKET_SECRET;
    else process.env.OFFICE_TICKET_SECRET = prev.secret;
    if (prev.store === undefined) delete process.env.CROK_OFFICE_STORE;
    else process.env.CROK_OFFICE_STORE = prev.store;
  }
  let download = Buffer.from("changed-bytes");
  const scan = {
    scanBuffer: async () => ({ result: "clean" }),
    scanFile: async () => ({ result: "clean" }),
  };
  live.setOfficeTestHooks({
    jwt,
    fetchResult: async () => download,
    scan,
  });
  const uid = "ada";
  const id = "ab".repeat(8);
  const docs = join(dir, uid, "docs");
  await mkdir(docs, { recursive: true });
  const meta = {
    id,
    kind: "cell",
    name: "Book",
    ext: "xlsx",
    folder: "Office",
    version: 4,
    size: 3,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await writeFile(join(docs, `${id}.json`), JSON.stringify(meta));
  await writeFile(join(docs, `${id}.xlsx`), Buffer.from("old"));
  const pass = officeTicket(secret, uid);
  const sessionUrl = `/crok/session?kind=cell&pane=1&doc=${id}&ticket=${encodeURIComponent(pass)}`;
  const opened = await callSigner(live, { method: "GET", url: sessionUrl });
  assert.equal(opened.status, 200);
  const firstKey = opened.body.document.key;
  assert.equal(firstKey, live.docKey(uid, id, 4));

  const closed = await callSigner(live, {
    method: "POST",
    url: `${callbackQuery(secret, uid, id, "cell")}`,
    body: JSON.stringify({
      status: 4,
      key: firstKey,
      token: live.signJwt({ status: 4, key: firstKey }, jwt),
    }),
  });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.error, 0);
  const reopened = await callSigner(live, { method: "GET", url: sessionUrl });
  assert.equal(reopened.body.document.key, firstKey);

  const savedKey = live.docKey(uid, id, 4);
  const saved = await callSigner(live, {
    method: "POST",
    url: callbackQuery(secret, uid, id, "cell"),
    body: JSON.stringify({
      status: 2,
      key: savedKey,
      url: "https://office.crok.us.com/cache/files/book.xlsx",
      filetype: "xlsx",
      token: live.signJwt({ status: 2, key: savedKey, url: "https://office.crok.us.com/cache/files/book.xlsx", filetype: "xlsx" }, jwt),
    }),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.error, 0);
  const afterSave = await callSigner(live, { method: "GET", url: sessionUrl });
  assert.equal(afterSave.body.document.key, live.docKey(uid, id, 5));
  assert.notEqual(afterSave.body.document.key, firstKey);

  const again = live.docKey(uid, id, 5);
  const same = await callSigner(live, {
    method: "POST",
    url: callbackQuery(secret, uid, id, "cell"),
    body: JSON.stringify({
      status: 2,
      key: again,
      url: "https://office.crok.us.com/cache/files/book.xlsx",
      filetype: "xlsx",
      token: live.signJwt({ status: 2, key: again, url: "https://office.crok.us.com/cache/files/book.xlsx", filetype: "xlsx" }, jwt),
    }),
  });
  assert.equal(same.body.error, 0);
  const afterSame = await callSigner(live, { method: "GET", url: sessionUrl });
  assert.equal(afterSame.body.document.key, again);

  download = Buffer.from("forced-bytes");
  const forced = await callSigner(live, {
    method: "POST",
    url: callbackQuery(secret, uid, id, "cell"),
    body: JSON.stringify({
      status: 6,
      key: again,
      url: "https://office.crok.us.com/cache/files/book.xlsx",
      filetype: "xlsx",
      token: live.signJwt({ status: 6, key: again, url: "https://office.crok.us.com/cache/files/book.xlsx", filetype: "xlsx" }, jwt),
    }),
  });
  assert.equal(forced.body.error, 0);
  assert.equal((await readFile(join(docs, `${id}.xlsx`))).toString(), "forced-bytes");
  const afterForce = await callSigner(live, { method: "GET", url: sessionUrl });
  assert.equal(afterForce.body.document.key, again);

  const removed = await callSigner(live, { method: "POST", url: `/crok/docs/${id}/delete?ticket=${encodeURIComponent(pass)}` });
  assert.equal(removed.status, 200);
  const restored = await callSigner(live, { method: "POST", url: `/crok/cubby/trash/${id}/restore?ticket=${encodeURIComponent(pass)}` });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.file.version, 6);
  const afterRestore = await callSigner(live, { method: "GET", url: sessionUrl });
  assert.equal(afterRestore.body.document.key, live.docKey(uid, id, 6));
  assert.notEqual(afterRestore.body.document.key, again);

  const bytes = Buffer.from("sheet");
  const sum = crypto.createHash("sha256").update(bytes).digest("hex");
  const started = await callSigner(live, {
    method: "POST",
    url: `/crok/cubby/uploads?ticket=${encodeURIComponent(pass)}`,
    headers: { origin: "https://crok.us.com", "content-type": "application/json" },
    body: JSON.stringify({ name: "Other.xlsx", folder: "Office", size: bytes.length }),
  });
  assert.equal(started.status, 200);
  const uploadId = started.body.upload.id;
  const chunk = await callSigner(live, {
    method: "PUT",
    url: `/crok/cubby/uploads/${uploadId}?offset=0&ticket=${encodeURIComponent(pass)}`,
    headers: {
      origin: "https://crok.us.com",
      "content-length": String(bytes.length),
      "x-chunk-sha256": sum,
    },
    body: bytes,
  });
  assert.equal(chunk.status, 200);
  const done = await callSigner(live, {
    method: "POST",
    url: `/crok/cubby/uploads/${uploadId}/complete?ticket=${encodeURIComponent(pass)}`,
    headers: { origin: "https://crok.us.com", "content-type": "application/json" },
    body: JSON.stringify({ sha256: sum }),
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.file.version, 0);
  assert.notEqual(done.body.file.id, id);
  assert.notEqual(live.docKey(uid, done.body.file.id, 0), afterRestore.body.document.key);
  await rm(dir, { recursive: true, force: true });
});

test("LAN ingest sends X-Crok-Hop and still accepts X-Boss-Hop", () => {
  const py = readFileSync(join(here, "lan_ingest.py"), "utf8");
  assert.match(py, /"X-Crok-Hop": "lan"/);
  assert.match(py, /headers\.get\("x-crok-hop"\) or headers\.get\("x-boss-hop"\)/);
  assert.doesNotMatch(py, /"X-Boss-Hop"/);
});

function loadSignerWithEnv(env) {
  const req = createRequire(import.meta.url);
  const sandbox = {
    require: req,
    module: { exports: {} },
    exports: {},
    process: { ...process, env: { ...env } },
    console,
    Buffer,
    URL,
    URLSearchParams,
    __filename: join(here, "office-session.js"),
    __dirname: here,
  };
  sandbox.exports = sandbox.module.exports;
  sandbox.require.main = { filename: "test" };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "office-session.js" });
  return sandbox.module.exports;
}

test("office signer adds exact LAN and overlay VPN origins from CROK_OFFICE_ALLOWED_ORIGINS", () => {
  const lan = "https://" + ["192", "168", "15", "32"].join(".");
  const overlayNetwork = "https://node1.overlay.example:8443";
  const unset = loadSignerWithEnv({});
  assert.deepEqual([...unset.ALLOWED_ORIGINS], ["https://crok.us.com", "https://staging.crok.us.com"]);
  assert.equal(unset.originAllowed(lan), false);
  assert.equal(unset.originAllowed(overlayNetwork), false);

  const set = loadSignerWithEnv({ CROK_OFFICE_ALLOWED_ORIGINS: `${lan}, ${overlayNetwork}` });
  assert.deepEqual([...set.ALLOWED_ORIGINS], ["https://crok.us.com", "https://staging.crok.us.com", lan, overlayNetwork]);
  for (const origin of ["https://crok.us.com", "https://staging.crok.us.com", lan, overlayNetwork]) {
    assert.equal(set.originAllowed(origin), true, origin);
  }
  for (const origin of [
    "https://" + ["192", "168", "15", "32"].join(".") + ":443",
    "http://" + ["192", "168", "15", "32"].join("."),
    "https://" + ["192", "168", "15", "33"].join("."),
    "https://node1.overlay.example",
    "https://node1.overlay.example:8443/",
    "*",
  ]) {
    assert.equal(set.originAllowed(origin), false, origin);
  }

  // Bad entries are ignored; the defaults stay. Never a wildcard.
  const junk = loadSignerWithEnv({
    CROK_OFFICE_ALLOWED_ORIGINS: `* null https://x.example/ https://a.example/path ftp://a.example https://Host.example ${lan} ${lan}`,
  });
  assert.deepEqual([...junk.ALLOWED_ORIGINS], ["https://crok.us.com", "https://staging.crok.us.com", lan]);
  assert.equal(junk.ALLOWED_ORIGINS.includes("*"), false);
  assert.deepEqual([...junk.allowedOriginsFrom({ CROK_OFFICE_ALLOWED_ORIGINS: "" })], [
    "https://crok.us.com",
    "https://staging.crok.us.com",
  ]);

  // The response echoes the request's own matched origin, otherwise the public origin. Never "*".
  assert.match(src, /return originAllowed\(origin\) \? origin : "https:\/\/crok\.us\.com";/);
  assert.doesNotMatch(src, /access-control-allow-origin":\s*"\*"/);
});
