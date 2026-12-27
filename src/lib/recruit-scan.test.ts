// Scanner client for the LAN cutover: /v2/scan, bearer, private CA, no shared Access secret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCANNER_DEADLINE_MS, readScannerCa, scanRemoteBytes, scannerHeaders } from "./clamav-client.ts";

const KEYS = [
  "CLAMD_SOCKET",
  "CLAMAV_URL",
  "CLAMAV_TOKEN",
  "CLAMAV_CA_FILE",
  "CF_ACCESS_CLIENT_ID",
  "CF_ACCESS_CLIENT_SECRET",
] as const;

function saveEnv() {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  return () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

function listen(server: http.Server | https.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

function close(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("scanner headers are the bearer only, including on a crok.us.com host", () => {
  const restore = saveEnv();
  try {
    process.env.CF_ACCESS_CLIENT_ID = "shared-id";
    process.env.CF_ACCESS_CLIENT_SECRET = "shared-secret";
    process.env.CLAMAV_TOKEN = "lan-bearer";
    for (const url of ["https://clamav.crok.us.com/scan", "https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan"]) {
      const headers = scannerHeaders(url);
      assert.equal(headers.authorization, "Bearer lan-bearer");
      assert.equal(headers["CF-Access-Client-Id"], undefined);
      assert.equal(headers["CF-Access-Client-Secret"], undefined);
      assert.equal(JSON.stringify(headers).includes("shared-secret"), false);
      assert.equal(JSON.stringify(headers).includes("shared-id"), false);
    }
  } finally {
    restore();
  }
});

test("an unreadable CLAMAV_CA_FILE fails closed before the request", async () => {
  const restore = saveEnv();
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url || "");
    res.end("[]");
  });
  const port = await listen(server);
  try {
    process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
    process.env.CLAMAV_CA_FILE = "/no/such/clamav-ca.pem";
    assert.throws(() => readScannerCa(process.env.CLAMAV_CA_FILE), /CLAMAV_CA_FILE cannot be read: \/no\/such\/clamav-ca\.pem/);
    assert.equal(await scanRemoteBytes(Buffer.from("hello"), "a.pdf"), "error");
    assert.deepEqual(hits, []);
    const empty = mkdtempSync(join(tmpdir(), "crok-clamav-ca-"));
    try {
      const path = join(empty, "empty.pem");
      writeFileSync(path, "not a cert\n");
      assert.throws(() => readScannerCa(path), /not a PEM certificate/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  } finally {
    await close(server);
    restore();
  }
});

test("loopback http calls /v2/scan and a bearer refuses plain http", async () => {
  const restore = saveEnv();
  const hits: { url: string; authorization?: string; access?: string; body: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      hits.push({
        url: req.url || "",
        authorization: req.headers.authorization,
        access: req.headers["cf-access-client-secret"] as string | undefined,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(req.url === "/v2/scan" ? 200 : 500, { "content-type": "application/json" });
      res.end(JSON.stringify([{ Status: "OK", Description: "", FileName: "a.pdf" }]));
    });
  });
  const port = await listen(server);
  try {
    process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
    process.env.CF_ACCESS_CLIENT_ID = "shared-id";
    process.env.CF_ACCESS_CLIENT_SECRET = "shared-secret";
    assert.equal(await scanRemoteBytes(Buffer.from("resume-bytes"), "a.pdf"), "clean");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.url, "/v2/scan");
    assert.equal(hits[0]!.authorization, undefined);
    assert.equal(hits[0]!.access, undefined);
    assert.match(hits[0]!.body, /name="file"/);
    assert.match(hits[0]!.body, /resume-bytes/);
    assert.equal(hits[0]!.body.includes("shared-secret"), false);

    process.env.CLAMAV_TOKEN = "lan-bearer";
    assert.equal(await scanRemoteBytes(Buffer.from("x"), "a.pdf"), null);
    assert.equal(hits.length, 1);
  } finally {
    await close(server);
    restore();
  }
});

test("CLAMAV_CA_FILE is used only for the scanner TLS request", async () => {
  const restore = saveEnv();
  const dir = mkdtempSync(join(tmpdir(), "crok-clamav-tls-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  const made = spawnSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
    { encoding: "utf8" },
  );
  assert.equal(made.status, 0, made.stderr);
  const hits: { url: string; authorization?: string; access?: string }[] = [];
  const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    hits.push({
      url: req.url || "",
      authorization: req.headers.authorization,
      access: req.headers["cf-access-client-secret"] as string | undefined,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify([{ Status: "OK", Description: "", FileName: "a.pdf" }]));
  });
  server.on("clientError", () => {});
  server.on("tlsClientError", () => {});
  const port = await listen(server);
  try {
    process.env.CLAMAV_URL = `https://127.0.0.1:${port}/scan`;
    process.env.CLAMAV_TOKEN = "lan-bearer";
    process.env.CF_ACCESS_CLIENT_SECRET = "shared-secret";
    process.env.CF_ACCESS_CLIENT_ID = "shared-id";
    assert.equal(await scanRemoteBytes(Buffer.from("eicar"), "eicar.txt"), "error");
    assert.equal(hits.length, 0);

    process.env.CLAMAV_CA_FILE = cert;
    assert.equal(await scanRemoteBytes(Buffer.from("ok"), "a.pdf"), "clean");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.url, "/v2/scan");
    assert.equal(hits[0]!.authorization, "Bearer lan-bearer");
    assert.equal(hits[0]!.access, undefined);
    assert.equal(JSON.stringify(hits[0]).includes("shared-secret"), false);
    assert.equal(JSON.stringify(hits[0]).includes("shared-id"), false);
  } finally {
    await close(server);
    rmSync(dir, { recursive: true, force: true });
    restore();
  }
});

test("plain http to a non-loopback host is an error, not an unset scanner", async () => {
  const saved = process.env.CLAMAV_URL;
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    process.env.CLAMAV_URL = "http://10.0.0.5:9443/scan";
    assert.equal(await scanRemoteBytes(Buffer.from("x"), "a.pdf"), "error");
    assert.match(lines.join("\n"), /plain http/);
    assert.doesNotMatch(lines.join("\n"), /10\.0\.0\.5/);
  } finally {
    console.error = orig;
    if (saved === undefined) delete process.env.CLAMAV_URL;
    else process.env.CLAMAV_URL = saved;
  }
});

test("the scanner deadline covers connect and a host that never answers", { timeout: 5_000 }, async () => {
  assert.equal(SCANNER_DEADLINE_MS, 20_000);
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.pause();
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
  const saved = process.env.CLAMAV_URL;
  try {
    process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
    const started = Date.now();
    assert.equal(await scanRemoteBytes(Buffer.from("x"), "a.pdf", 400), "error");
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2_000, `accepted connection took ${elapsed}ms`);
    assert.ok(elapsed >= 300, `accepted connection returned too fast (${elapsed}ms)`);

    process.env.CLAMAV_URL = "https://" + ["192", "168", "15", "1"].join(".") + ":9/scan";
    const blackhole = Date.now();
    assert.equal(await scanRemoteBytes(Buffer.from("x"), "a.pdf", 400), "error");
    const blackholeMs = Date.now() - blackhole;
    assert.ok(blackholeMs < 2_000, `unreachable host took ${blackholeMs}ms`);
  } finally {
    if (saved === undefined) delete process.env.CLAMAV_URL;
    else process.env.CLAMAV_URL = saved;
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
