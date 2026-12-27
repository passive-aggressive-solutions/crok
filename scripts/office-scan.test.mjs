/**
 * Office health on the office container: --doctor fails until the authenticated gateway
 * answers with the bearer. The URL, the bearer, and the certificate stay off
 * stdout and stderr.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import https from "node:https";

const here = dirname(fileURLToPath(import.meta.url));
const bearer = "office-scan-bearer-value";
const plantedHost = ["192", "168", "15", "20"].join(".");
const dir = mkdtempSync(join(tmpdir(), "crok-office-scan-"));
const keyPath = join(dir, "key.pem");
const certPath = join(dir, "cert.pem");

for (const name of ["office-session.js", "clamd-instream.cjs", "clamd-instream.mjs", "scan-gateway.mjs"]) {
  copyFileSync(join(here, name), join(dir, name));
}
const signer = join(dir, "office-session.js");

execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
  ],
  { stdio: "pipe" },
);

let hits = 0;
let mode = "ok";
const gateway = https.createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    hits += 1;
    const auth = String(req.headers.authorization || "");
    if (mode === "deny" || auth !== `Bearer ${bearer}`) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end(`refused ${bearer} ${certPath}`);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify([{ Status: "OK", Description: "", FileName: "crok.txt" }]));
  });
});

const port = await new Promise((resolve) => {
  gateway.listen(0, "127.0.0.1", () => {
    const address = gateway.address();
    resolve(typeof address === "object" && address ? address.port : 0);
  });
});

function run(extra) {
  const env = { PATH: process.env.PATH || "" };
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [signer, "--doctor"], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function quiet(result) {
  const text = `${result.stdout}\n${result.stderr}`;
  assert.equal(text.includes(bearer), false, text);
  assert.equal(text.includes(certPath), false, text);
  assert.equal(text.includes(plantedHost), false, text);
  assert.equal(text.includes(String(port)), false, text);
  return text;
}

test("office doctor fails until the gateway answers with the bearer", async () => {
  hits = 0;
  const missing = await run({ CLAMAV_URL: `https://127.0.0.1:${port}/scan` });
  assert.equal(missing.status, 1, quiet(missing));
  assert.match(missing.stderr, /no bearer/);
  assert.equal(hits, 0);

  const placeholder = await run({
    CLAMAV_URL: `https://127.0.0.1:${port}/scan`,
    CLAMAV_TOKEN: "CHANGE_ME",
    CLAMAV_CA_FILE: certPath,
  });
  assert.equal(placeholder.status, 1, quiet(placeholder));
  assert.match(placeholder.stderr, /no bearer/);
  assert.equal(hits, 0);

  mode = "deny";
  const refused = await run({
    CLAMAV_URL: `https://127.0.0.1:${port}/scan`,
    CLAMAV_TOKEN: bearer,
    CLAMAV_CA_FILE: certPath,
  });
  assert.equal(refused.status, 1, quiet(refused));
  assert.match(refused.stderr, /Virus scanner unavailable/);
  assert.equal(hits, 1);

  hits = 0;
  const blocked = await run({
    CLAMAV_URL: `https://127.0.0.1:${port}/scan`,
    CLAMAV_TOKEN: bearer,
    CLAMAV_CA_FILE: certPath,
    CLAMD_HOST: plantedHost,
    CLAMD_PORT: "3310",
  });
  assert.equal(blocked.status, 1, quiet(blocked));
  assert.match(blocked.stderr, /CLAMD_HOST and CLAMD_PORT are not used/);
  assert.equal(hits, 0);

  mode = "ok";
  const ready = await run({
    CLAMAV_URL: `https://127.0.0.1:${port}/scan`,
    CLAMAV_TOKEN: bearer,
    CLAMAV_CA_FILE: certPath,
  });
  assert.equal(ready.status, 0, quiet(ready));
  assert.match(ready.stdout, /Authenticated scanner answering/);
  assert.equal(ready.stderr, "");
});

test.after(() => {
  gateway.close();
  rmSync(dir, { recursive: true, force: true });
});
