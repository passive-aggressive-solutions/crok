/**
 * My Files ownership: the ticket's uid is the only user a cubby call may touch.
 * Another user's file id is not found. Trash bytes stay in the quota until purge.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import http from "node:http";
import vm from "node:vm";
import crypto from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const secret = "c".repeat(32);
const store = mkdtempSync(join(tmpdir(), "crok-cubby-"));
const prevSecret = process.env.OFFICE_TICKET_SECRET;
const prevStore = process.env.CROK_OFFICE_STORE;
const SCAN_KEYS = ["CLAMD_SOCKET", "CLAMD_HOST", "CLAMD_PORT", "CLAMAV_URL", "CLAMAV_TOKEN", "CLAMAV_CA_FILE"];
const savedScan = Object.fromEntries(SCAN_KEYS.map((key) => [key, process.env[key]]));
process.env.OFFICE_TICKET_SECRET = secret;
process.env.CROK_OFFICE_STORE = store;
for (const key of SCAN_KEYS) delete process.env[key];

const gateway = await new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (body.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")) {
        res.writeHead(406, { "content-type": "application/json" });
        res.end(JSON.stringify([{ Status: "FOUND", Description: "Eicar-Test-Signature", FileName: "a" }]));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ Status: "OK", Description: "", FileName: "a" }]));
    });
  });
  server.listen(0, "127.0.0.1", () => resolve(server));
});
process.env.CLAMAV_URL = `http://127.0.0.1:${gateway.address().port}/scan`;

function loadSigner() {
  const req = createRequire(import.meta.url);
  const src = readFileSync(join(here, "office-session.js"), "utf8");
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

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function ticket(uid) {
  const body = b64url(Buffer.from(JSON.stringify({ uid, exp: Math.floor(Date.now() / 1000) + 300 })));
  const sig = b64url(crypto.createHmac("sha256", secret).update(body).digest());
  return `${body}.${sig}`;
}

function call(method, path, { ticket: tok, json, raw, headers } = {}) {
  const body = raw ?? (json != null ? Buffer.from(JSON.stringify(json)) : null);
  const req = new EventEmitter();
  req.method = method;
  req.url = `${path}${path.includes("?") ? "&" : "?"}ticket=${encodeURIComponent(tok)}`;
  req.headers = {
    host: "office.crok.us.com",
    origin: "https://crok.us.com",
    "content-type": raw ? "application/octet-stream" : "application/json",
    ...(body ? { "content-length": String(body.length) } : {}),
    ...(headers ?? {}),
  };
  req.destroy = () => {};
  let sent = false;
  const orig = req.on.bind(req);
  req.on = (ev, fn) => {
    const ret = orig(ev, fn);
    if (!sent && (ev === "data" || ev === "end")) {
      sent = true;
      process.nextTick(() => {
        if (body?.length) req.emit("data", body);
        req.emit("end");
        req.emit("close");
      });
    }
    return ret;
  };
  let status = 0;
  let payload = "";
  const res = {
    headersSent: false,
    writeHead(code) {
      status = code;
      this.headersSent = true;
    },
    setHeader() {},
    end(data) {
      payload = data == null ? "" : String(data);
    },
    destroy() {},
  };
  const done = new Promise((resolve) => {
    const origEnd = res.end.bind(res);
    res.end = (data) => {
      origEnd(data);
      resolve({ status, json: payload ? JSON.parse(payload) : {} });
    };
  });
  return Promise.resolve(signer.handle(req, res)).then(() => done);
}

test("another user cannot see or change a private file, and trash keeps the quota", async () => {
  const a = ticket("user-a");
  const b = ticket("user-b");
  const bytes = Buffer.from("hi");
  const sum = crypto.createHash("sha256").update(bytes).digest("hex");

  const started = await call("POST", "/crok/cubby/uploads", { ticket: a, json: { name: "note.txt", folder: "", size: bytes.length } });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const uploadId = started.json.upload.id;
  const put = await call("PUT", `/crok/cubby/uploads/${uploadId}?offset=0`, {
    ticket: a,
    raw: bytes,
    headers: { "x-chunk-sha256": sum },
  });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  const done = await call("POST", `/crok/cubby/uploads/${uploadId}/complete`, { ticket: a, json: {} });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  const id = done.json.file.id;

  const mine = await call("GET", "/crok/cubby/index", { ticket: a });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.files.length, 1);
  assert.equal(mine.json.usage.filesBytes, bytes.length);
  assert.equal(mine.json.usage.trashBytes, 0);
  assert.equal(mine.json.usage.used, mine.json.usage.filesBytes + mine.json.usage.trashBytes + mine.json.usage.uploadBytes);

  const paths = [
    ["GET", `/crok/cubby/files/${id}`],
    ["GET", `/crok/cubby/files/${id}/link`],
    ["POST", `/crok/cubby/files/${id}/rename`, { name: "nope.txt" }],
    ["POST", `/crok/cubby/files/${id}/move`, { folder: "Stolen" }],
    ["POST", `/crok/cubby/files/${id}/copy`, { folder: "" }],
    ["POST", `/crok/cubby/files/${id}/delete`],
    ["POST", `/crok/cubby/trash/${id}/restore`],
    ["POST", `/crok/cubby/trash/${id}/purge`],
  ];
  for (const [method, path, json] of paths) {
    const res = await call(method, path, { ticket: b, json });
    assert.equal(res.status, 404, `${method} ${path} -> ${res.status} ${JSON.stringify(res.json)}`);
  }
  const theirs = await call("GET", "/crok/cubby/index", { ticket: b });
  assert.equal(theirs.json.files.length, 0);
  const theirTrash = await call("GET", "/crok/cubby/trash", { ticket: b });
  assert.equal(theirTrash.json.files.length, 0);

  const copied = await call("POST", `/crok/cubby/files/${id}/copy`, { ticket: a, json: { folder: "" } });
  assert.equal(copied.status, 200, JSON.stringify(copied.json));
  assert.notEqual(copied.json.file.id, id);

  const deleted = await call("POST", `/crok/cubby/files/${id}/delete`, { ticket: a });
  assert.equal(deleted.status, 200);
  const afterDelete = await call("GET", "/crok/cubby/index", { ticket: a });
  assert.equal(afterDelete.json.files.length, 1, "the copy is still live");
  assert.ok(afterDelete.json.usage.trashBytes >= bytes.length);
  assert.equal(
    afterDelete.json.usage.used,
    afterDelete.json.usage.filesBytes + afterDelete.json.usage.trashBytes + afterDelete.json.usage.uploadBytes,
  );
  assert.ok(afterDelete.json.usage.used >= afterDelete.json.usage.filesBytes + bytes.length);

  const { mintCubbyPurgePermit } = createRequire(import.meta.url)("./cubby-purge-permit.cjs");
  const permit = mintCubbyPurgePermit(secret, "user-a", id);
  const purged = await call("POST", `/crok/cubby/trash/${id}/purge`, { ticket: a, json: { permit } });
  assert.equal(purged.status, 200);
  const afterPurge = await call("GET", "/crok/cubby/usage", { ticket: a });
  assert.equal(afterPurge.json.usage.trashBytes, 0);
  assert.equal(afterPurge.json.usage.filesBytes, bytes.length);
  assert.equal(afterPurge.json.usage.used, bytes.length);

  const bAgain = await call("POST", `/crok/cubby/trash/${id}/purge`, { ticket: b });
  assert.equal(bAgain.status, 404);
});

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

test("a scan that is not clean deletes the My Files upload", async () => {
  const a = ticket("user-scan");
  const bytes = Buffer.from(EICAR);
  const sum = crypto.createHash("sha256").update(bytes).digest("hex");
  const started = await call("POST", "/crok/cubby/uploads", { ticket: a, json: { name: "eicar.txt", folder: "", size: bytes.length } });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const uploadId = started.json.upload.id;
  const put = await call("PUT", `/crok/cubby/uploads/${uploadId}?offset=0`, {
    ticket: a,
    raw: bytes,
    headers: { "x-chunk-sha256": sum },
  });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  const done = await call("POST", `/crok/cubby/uploads/${uploadId}/complete`, { ticket: a, json: {} });
  assert.equal(done.status, 422, JSON.stringify(done.json));
  assert.match(done.json.error, /virus scan found a threat/);
  assert.equal(JSON.stringify(done.json).includes("EICAR"), false);
  const gone = await call("GET", `/crok/cubby/uploads/${uploadId}`, { ticket: a });
  assert.equal(gone.status, 404);
  const index = await call("GET", "/crok/cubby/index", { ticket: a });
  assert.equal(index.json.files.length, 0);
});

test.after(async () => {
  await new Promise((resolve) => gateway.close(resolve));
  rmSync(store, { recursive: true, force: true });
  if (prevSecret === undefined) delete process.env.OFFICE_TICKET_SECRET;
  else process.env.OFFICE_TICKET_SECRET = prevSecret;
  if (prevStore === undefined) delete process.env.CROK_OFFICE_STORE;
  else process.env.CROK_OFFICE_STORE = prevStore;
  for (const key of SCAN_KEYS) {
    if (savedScan[key] === undefined) delete process.env[key];
    else process.env[key] = savedScan[key];
  }
});
