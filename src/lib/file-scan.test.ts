import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clamdEndpoint, TCP_REFUSAL } from "../../scripts/clamd-instream.mjs";
import { gatewayFileDeadline, probeScanner, scanClientFailure, scanGatewayBytes, scanGatewayFile, scanGatewayStream, scannerHeaders as gatewayHeaders, SCANNER_TRY_AGAIN, SCAN_TIMED_OUT } from "../../scripts/scan-gateway.mjs";
import { scannerHeaders } from "./clamav-client.ts";
import { FILE_INFECTED, FileScanError, installFileScan, requireCleanResponse, requireCleanStream, requireCleanUpload, SCANNER_UNAVAILABLE } from "./file-scan.ts";

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

const KEYS = ["CLAMD_SOCKET", "CLAMD_HOST", "CLAMD_PORT", "CLAMAV_URL", "CLAMAV_TOKEN", "CLAMAV_CA_FILE", "CLAMAV_FILE_TIMEOUT_MS", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

function restoreEnv(): void {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

function clearScanEnv(): void {
  for (const key of KEYS) delete process.env[key];
}

after(() => {
  installFileScan(null);
  restoreEnv();
});

/** Loopback stand-in for clamav-rest /v2/scan. Reads the multipart body once. */
function fakeGateway(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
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
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("scanner address", () => {
  it("refuses a network clamd port and keeps a unix socket on this machine", () => {
    assert.equal(clamdEndpoint({ CLAMD_HOST: ["192", "168", "15", "20"].join(".") })?.kind, "bad");
    assert.equal(clamdEndpoint({ CLAMD_HOST: "127.0.0.1", CLAMD_PORT: "3310" })?.kind, "bad");
    const refused = clamdEndpoint({ CLAMD_PORT: "3310" });
    assert.equal(refused?.kind, "bad");
    if (refused?.kind === "bad") assert.match(refused.reason, /CLAMD_HOST and CLAMD_PORT/);
    assert.equal(TCP_REFUSAL.includes("3310"), false);
    assert.equal(clamdEndpoint({ CLAMD_SOCKET: "clamd.ctl" })?.kind, "bad");
    assert.deepEqual(clamdEndpoint({ CLAMD_SOCKET: "/run/clamav/clamd.ctl" }), { kind: "socket", path: "/run/clamav/clamd.ctl" });
    assert.equal(clamdEndpoint({ CLAMD_SOCKET: "/run/clamav/clamd.ctl", CLAMD_HOST: "10.0.0.5" })?.kind, "bad");
    assert.equal(clamdEndpoint({}), null);
  });

  it("waits at least 5 minutes and at most 40 minutes", () => {
    const quiet = {} as NodeJS.ProcessEnv;
    const twoGb = gatewayFileDeadline(2 * 1024 * 1024 * 1024, quiet);
    assert.equal(twoGb, 2_400_000);
    assert.ok(twoGb < 2_700_000);
    assert.equal(gatewayFileDeadline(1, quiet), 300_000);
    assert.equal(gatewayFileDeadline(43 * 1024 * 1024, quiet), 300_000);
    assert.equal(gatewayFileDeadline(100 * 1024 * 1024, quiet), 500_000);
    assert.equal(gatewayFileDeadline(600 * 1024 * 1024, quiet), 2_400_000);
    assert.equal(gatewayFileDeadline(43 * 1024 * 1024, { CLAMAV_FILE_TIMEOUT_MS: "600000" } as NodeJS.ProcessEnv), 600_000);
    assert.equal(gatewayFileDeadline(43 * 1024 * 1024, { CLAMAV_FILE_TIMEOUT_MS: "50" } as NodeJS.ProcessEnv), 300_000);
    assert.equal(gatewayFileDeadline(600 * 1024 * 1024, { CLAMAV_FILE_TIMEOUT_MS: "3000000" } as NodeJS.ProcessEnv), 2_400_000);
    const gateway = readFileSync(join(import.meta.dirname, "..", "..", "scripts", "scan-gateway.mjs"), "utf8");
    assert.match(gateway, /gatewayFileDeadline\(bytes\?\.byteLength/);
    assert.match(gateway, /gatewayFileDeadline\(byteLength/);
    assert.match(gateway, /gatewayFileDeadline\(statSync/);
  });

  it("maps a client deadline and a refused gateway to different sentences", () => {
    const timeout = scanClientFailure(Object.assign(new Error("timeout"), { code: "FileScanTimeout", name: "FileScanTimeout" }));
    assert.equal(timeout.detail, SCAN_TIMED_OUT);
    assert.equal(timeout.code, "FileScanTimeout");
    const aborted = scanClientFailure(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
    assert.equal(aborted.detail, SCAN_TIMED_OUT);
    assert.equal(aborted.code, "FileScanTimeout");
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]) {
      const row = scanClientFailure(Object.assign(new Error(`connect ${code}`), { code }));
      assert.equal(row.detail, SCANNER_TRY_AGAIN, code);
      assert.equal(row.code, "FileScanUnavailable", code);
    }
    const other = scanClientFailure(new Error("scanner response is too large"));
    assert.equal(other.detail, SCANNER_UNAVAILABLE);
    assert.equal(other.code, undefined);
  });

  it("sends the bearer only, and never Cloudflare Access headers", () => {
    const env = {
      CLAMAV_TOKEN: "lan-bearer",
      CF_ACCESS_CLIENT_ID: "shared-id",
      CF_ACCESS_CLIENT_SECRET: "shared-secret",
    };
    for (const key of Object.keys(env)) process.env[key] = env[key as keyof typeof env];
    try {
      const lan = "https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan";
      const named = "https://files.crok.us.com/scan";
      for (const url of [lan, named]) {
        const headers = gatewayHeaders(process.env, url);
        assert.deepEqual(headers, scannerHeaders(url));
        assert.equal(headers.authorization, "Bearer lan-bearer");
        assert.equal(headers["CF-Access-Client-Id"], undefined);
        assert.equal(JSON.stringify(headers).includes("shared-secret"), false);
        assert.equal(JSON.stringify(headers).includes("shared-id"), false);
      }
    } finally {
      clearScanEnv();
    }
  });
});

describe("upload scan", () => {
  it("rejects when the gateway is not set up", async () => {
    clearScanEnv();
    installFileScan("live");
    const started = Date.now();
    await assert.rejects(() => requireCleanUpload(Buffer.from("plain")), new RegExp(SCANNER_UNAVAILABLE));
    assert.ok(Date.now() - started < 1000);
    const down = await probeScanner(process.env, 500);
    assert.equal(down.ok, false);
    assert.match(down.detail, /not set up/);
    assert.equal(down.detail.includes("http"), false);
  });

  it("does not dial a network clamd port", async () => {
    clearScanEnv();
    process.env.CLAMD_HOST = ["192", "168", "15", "81"].join(".");
    process.env.CLAMD_PORT = "3310";
    process.env.CLAMAV_URL = "https://" + ["192", "168", "15", "81"].join(".") + ":9443/scan";
    installFileScan("live");
    await assert.rejects(() => requireCleanUpload(Buffer.from("plain")), /not used/);
    const probed = await probeScanner(process.env, 500);
    assert.equal(probed.ok, false);
    assert.match(probed.detail, /not used/);
    assert.equal(probed.detail.includes(["192", "168", "15", "81"].join(".")), false);
  });

  it("accepts a clean file and rejects EICAR through the gateway", async () => {
    const gateway = await fakeGateway();
    clearScanEnv();
    process.env.CLAMAV_URL = `http://127.0.0.1:${gateway.port}/scan`;
    installFileScan("live");
    try {
      const ping = await probeScanner(process.env, 2000);
      assert.equal(ping.ok, true);
      assert.equal(ping.detail.includes(String(gateway.port)), false);
      const pdf = Buffer.alloc(256 * 1024, 0x25);
      pdf.write("%PDF-1.4 synthetic", 0);
      const started = Date.now();
      await requireCleanUpload(pdf, "sample.pdf");
      assert.ok(Date.now() - started < 2000);
      await assert.rejects(() => requireCleanUpload(Buffer.from(`note\n${EICAR}\n`), "eicar.txt"), new RegExp(FILE_INFECTED));
    } finally {
      await gateway.close();
      clearScanEnv();
    }
  });

  it("the test hook rejects EICAR without a gateway", async () => {
    installFileScan(null);
    clearScanEnv();
    await requireCleanUpload(Buffer.from("%PDF-1.4"));
    await assert.rejects(() => requireCleanUpload(Buffer.from(EICAR)), new RegExp(FILE_INFECTED));
  });
});

const MARKER = "crok-retry-marker";
const CLEAN_BODY = JSON.stringify([{ Status: "OK", Description: "", FileName: "a" }]);
const FOUND_BODY = JSON.stringify([{ Status: "FOUND", Description: "Eicar-Test-Signature", FileName: "a" }]);

function reply(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
}

/** Loopback stand-in whose handler sees each full multipart body. */
function scriptedGateway(
  onBody: (hit: number, body: string, req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ hits: () => number; bodies: string[]; close: () => Promise<void>; port: number }> {
  const bodies: string[] = [];
  let hits = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("error", () => {});
    res.on("error", () => {});
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      hits += 1;
      const body = Buffer.concat(chunks).toString("utf8");
      bodies.push(body);
      onBody(hits, body, req, res);
    });
  });
  server.on("clientError", () => {});
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        hits: () => hits,
        bodies,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function withLiveGateway(
  onBody: (hit: number, body: string, req: http.IncomingMessage, res: http.ServerResponse) => void,
  run: (gateway: { hits: () => number; bodies: string[] }) => Promise<void>,
): Promise<string[]> {
  const gateway = await scriptedGateway(onBody);
  clearScanEnv();
  process.env.CLAMAV_URL = `http://127.0.0.1:${gateway.port}/scan`;
  installFileScan("live");
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  try {
    await run(gateway);
    return logs;
  } finally {
    console.error = orig;
    await gateway.close();
    clearScanEnv();
    installFileScan(null);
  }
}

function assertResent(bodies: string[]): void {
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0]?.includes(MARKER));
  assert.ok(bodies[1]?.includes(MARKER));
}

function assertRetryLog(logs: string[], why: string): void {
  assert.deepEqual(logs, [`[scan-gateway] retrying once after ${why}`]);
  assert.equal(logs.join("\n").includes(MARKER), false);
}

describe("gateway retry", () => {
  it("accepts a file when the first scan is 502 and the retry is clean", async () => {
    const logs = await withLiveGateway((hit, _body, _req, res) => {
      if (hit === 1) reply(res, 502, JSON.stringify({ error: "scanner unavailable" }));
      else reply(res, 200, CLEAN_BODY);
    }, async (gateway) => {
      const started = Date.now();
      await requireCleanUpload(Buffer.from(MARKER), "a.bin");
      assert.ok(Date.now() - started >= 450);
      assert.equal(gateway.hits(), 2);
      assertResent(gateway.bodies);
    });
    assertRetryLog(logs, "502");
  });

  it("rejects with the same message when both scans are 502", async () => {
    const logs = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 502, JSON.stringify({ error: "scanner unavailable" }));
    }, async (gateway) => {
      await assert.rejects(
        () => requireCleanUpload(Buffer.from(MARKER), "a.bin"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "unavailable");
          assert.equal(err.message, SCANNER_UNAVAILABLE);
          return true;
        },
      );
      assert.equal(gateway.hits(), 2);
      assertResent(gateway.bodies);
    });
    assertRetryLog(logs, "502");
  });

  it("does not retry an infected file", async () => {
    const logs = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 406, FOUND_BODY);
    }, async (gateway) => {
      const started = Date.now();
      await assert.rejects(
        () => requireCleanUpload(Buffer.from(MARKER), "eicar.txt"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "infected");
          assert.equal(err.message, FILE_INFECTED);
          return true;
        },
      );
      assert.equal(gateway.hits(), 1);
      assert.ok(Date.now() - started < 450);
    });
    assert.deepEqual(logs, []);
  });

  it("does not retry 401, 403, or 413", async () => {
    for (const status of [401, 403, 413]) {
      const logs = await withLiveGateway((_hit, _body, _req, res) => {
        reply(res, status, "nope");
      }, async (gateway) => {
        const started = Date.now();
        await assert.rejects(
          () => requireCleanUpload(Buffer.from(MARKER), "a.bin"),
          (err: unknown) => {
            assert.ok(err instanceof FileScanError);
            assert.equal(err.kind, "unavailable");
            assert.equal(err.message, SCANNER_UNAVAILABLE);
            return true;
          },
        );
        assert.equal(gateway.hits(), 1, String(status));
        assert.ok(Date.now() - started < 450, String(status));
      });
      assert.deepEqual(logs, [], String(status));
    }
  });

  it("retries a dropped connection once and then accepts a clean scan", async () => {
    const logs = await withLiveGateway((hit, _body, req, res) => {
      if (hit === 1) {
        req.socket?.destroy();
        return;
      }
      reply(res, 200, CLEAN_BODY);
    }, async (gateway) => {
      await requireCleanUpload(Buffer.from(MARKER), "a.bin");
      assert.equal(gateway.hits(), 2);
      assertResent(gateway.bodies);
    });
    assert.equal(logs.length, 1);
    assert.match(logs[0] || "", /^\[scan-gateway\] retrying once after (ECONNRESET|EPIPE|ECONNABORTED|disconnect)$/);
    assert.equal(logs.join("\n").includes(MARKER), false);
  });

  it("does not retry a timeout that used the deadline", async () => {
    let hits = 0;
    const sockets = new Set<import("node:net").Socket>();
    const server = http.createServer((req) => {
      hits += 1;
      req.on("error", () => {});
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    const port = await new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
    clearScanEnv();
    process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
    const logs: string[] = [];
    const orig = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(" "));
    };
    try {
      const started = Date.now();
      const row = await scanGatewayBytes(Buffer.from(MARKER), "a.bin", process.env, 300);
      const elapsed = Date.now() - started;
      assert.equal(row.result, "unavailable");
      assert.equal(row.detail, SCAN_TIMED_OUT);
      assert.equal(row.code, "FileScanTimeout");
      assert.equal(hits, 1);
      assert.deepEqual(logs, []);
      assert.ok(elapsed < 900, `timeout took ${elapsed}ms`);
    } finally {
      console.error = orig;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      clearScanEnv();
    }
  });

  it("retries a refused gateway once, then says to try again", async () => {
    const server = http.createServer();
    const port = await new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
    await new Promise<void>((done) => server.close(() => done()));
    clearScanEnv();
    process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
    process.env.CLAMAV_FILE_TIMEOUT_MS = "8000";
    installFileScan("live");
    const logs: string[] = [];
    const orig = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(" "));
    };
    try {
      const started = Date.now();
      await assert.rejects(
        () => requireCleanUpload(Buffer.from("a"), "a.bin"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "unavailable");
          assert.equal(err.name, "FileScanError");
          assert.equal(err.message, SCANNER_TRY_AGAIN);
          return true;
        },
      );
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 1_800, `refused retry took ${elapsed}ms`);
      assert.ok(elapsed < 5_000, `refused retry took ${elapsed}ms`);
      assert.equal(logs.length, 1);
      assert.match(logs[0] || "", /ECONNREFUSED/);
    } finally {
      console.error = orig;
      clearScanEnv();
      installFileScan(null);
    }
  });

  it("turns the client deadline into FileScanTimeout", async () => {
    let hits = 0;
    const sockets = new Set<import("node:net").Socket>();
    const server = http.createServer((req) => {
      hits += 1;
      req.on("error", () => {});
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    const port = await new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
    clearScanEnv();
    process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
    process.env.CLAMAV_FILE_TIMEOUT_MS = "1000";
    installFileScan("live");
    try {
      const started = Date.now();
      await assert.rejects(
        () => requireCleanUpload(Buffer.from("a"), "a.bin"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "timeout");
          assert.equal(err.code, "FileScanTimeout");
          assert.equal(err.name, "FileScanTimeout");
          assert.equal(err.message, SCAN_TIMED_OUT);
          return true;
        },
      );
      const elapsed = Date.now() - started;
      assert.equal(hits, 1);
      assert.ok(elapsed >= 900, `deadline took ${elapsed}ms`);
      assert.ok(elapsed < 2_500, `deadline took ${elapsed}ms`);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      clearScanEnv();
      installFileScan(null);
    }
  });

  it("does not retry an explicit scan verdict and does not treat it as clean", async () => {
    const okOn502 = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 502, CLEAN_BODY);
    }, async (gateway) => {
      await assert.rejects(
        () => requireCleanUpload(Buffer.from(MARKER), "a.bin"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "unavailable");
          assert.equal(err.message, SCANNER_UNAVAILABLE);
          return true;
        },
      );
      assert.equal(gateway.hits(), 1);
    });
    assert.deepEqual(okOn502, []);

    const foundOn502 = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 502, FOUND_BODY);
    }, async (gateway) => {
      await assert.rejects(
        () => requireCleanUpload(Buffer.from(MARKER), "eicar.txt"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "infected");
          assert.equal(err.message, FILE_INFECTED);
          return true;
        },
      );
      assert.equal(gateway.hits(), 1);
    });
    assert.deepEqual(foundOn502, []);
  });

  it("resends a streamed file after a 502 and accepts the clean retry", async () => {
    const logs = await withLiveGateway((hit, _body, _req, res) => {
      if (hit === 1) reply(res, 502, JSON.stringify({ error: "scanner unavailable" }));
      else reply(res, 200, CLEAN_BODY);
    }, async (gateway) => {
      const bytes = Buffer.from(MARKER);
      async function* chunks() {
        yield bytes.subarray(0, 4);
        yield bytes.subarray(4);
      }
      await requireCleanStream(chunks(), bytes.length, "a.bin");
      assert.equal(gateway.hits(), 2);
      assertResent(gateway.bodies);
    });
    assertRetryLog(logs, "502");
  });

  it("rereads a file from disk after a 503 and accepts the clean retry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-scan-retry-"));
    const filePath = join(dir, "a.bin");
    writeFileSync(filePath, MARKER);
    try {
      const logs = await withLiveGateway((hit, _body, _req, res) => {
        if (hit === 1) reply(res, 503, JSON.stringify({ error: "scanner unavailable" }));
        else reply(res, 200, CLEAN_BODY);
      }, async (gateway) => {
        const row = await scanGatewayFile(filePath, process.env);
        assert.equal(row.result, "clean");
        assert.equal(row.detail, "");
        assert.equal(gateway.hits(), 2);
        assertResent(gateway.bodies);
      });
      assertRetryLog(logs, "503");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const OVERFLOW = "OVERFLOW-BYTES";

function byteStream(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= parts.length) {
        controller.close();
        return;
      }
      const part = parts[i];
      i += 1;
      if (part) controller.enqueue(part);
    },
  });
}

/** Counts the request as soon as headers arrive, including one the client aborts. */
function wireGateway(): Promise<{ port: number; hits: () => number; opened: () => number; text: () => string; close: () => Promise<void> }> {
  const chunks: Buffer[] = [];
  const sockets = new Set<import("node:net").Socket>();
  let hits = 0;
  let opened = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("error", () => {});
    req.on("end", () => {
      if (!res.writableEnded) reply(res, 502, JSON.stringify({ error: "scanner unavailable" }));
    });
  });
  server.on("connection", (socket) => {
    opened += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  });
  server.on("clientError", () => {});
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        hits: () => hits,
        opened: () => opened,
        text: () => Buffer.concat(chunks).toString("utf8"),
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

async function withWire(
  run: (gateway: { hits: () => number; opened: () => number; text: () => string }) => Promise<void>,
): Promise<string[]> {
  const gateway = await wireGateway();
  clearScanEnv();
  process.env.CLAMAV_URL = `http://127.0.0.1:${gateway.port}/scan`;
  installFileScan("live");
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  try {
    await run(gateway);
    return logs;
  } finally {
    console.error = orig;
    await gateway.close();
    clearScanEnv();
    installFileScan(null);
  }
}

describe("scan length", () => {
  it("aborts a stream longer than the declared length before the extra bytes are written", async () => {
    const logs = await withWire(async (gateway) => {
      const started = Date.now();
      const declared = 64 * 1024;
      const legal = Buffer.alloc(declared, 0x41);
      legal.write("LEGAL-BYTES", 0);
      async function* chunks() {
        yield legal;
        yield Buffer.from(OVERFLOW);
      }
      const row = await scanGatewayStream(chunks(), "song.flac", declared, process.env, 2000);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(row.result, "unavailable");
      assert.equal(row.detail, SCANNER_UNAVAILABLE);
      assert.equal(gateway.opened(), 1);
      assert.ok(gateway.hits() <= 1);
      assert.ok(gateway.text().includes("LEGAL-BYTES"));
      assert.equal(gateway.text().includes(OVERFLOW), false);
      assert.ok(Date.now() - started < 1000);
    });
    assert.deepEqual(logs, []);
  });

  it("rejects a stream shorter than the declared length without a retry", async () => {
    const logs = await withWire(async (gateway) => {
      const started = Date.now();
      await assert.rejects(
        () => requireCleanStream((async function* () { yield Buffer.from("abcd"); })(), 32, "song.flac"),
        (err: unknown) => {
          assert.ok(err instanceof FileScanError);
          assert.equal(err.kind, "unavailable");
          assert.equal(err.message, SCANNER_UNAVAILABLE);
          return true;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(gateway.opened(), 1);
      assert.ok(gateway.hits() <= 1);
      assert.ok(Date.now() - started < 1000);
    });
    assert.deepEqual(logs, []);
  });

  it("scans a correct large stream once", async () => {
    const size = 256 * 1024;
    const payload = Buffer.alloc(size, 0x61);
    payload.write("HEADMARK", 0);
    payload.write("TAILMARK", size - 8);
    const logs = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 200, CLEAN_BODY);
    }, async (gateway) => {
      async function* chunks() {
        const step = 64 * 1024;
        for (let i = 0; i < payload.length; i += step) yield payload.subarray(i, i + step);
      }
      await requireCleanStream(chunks(), payload.length, "song.flac");
      assert.equal(gateway.hits(), 1);
      assert.equal(gateway.bodies.length, 1);
      assert.ok(gateway.bodies[0]?.includes("HEADMARK"));
      assert.ok(gateway.bodies[0]?.includes("TAILMARK"));
    });
    assert.deepEqual(logs, []);
  });

  it("scans the response body length, not a smaller caller total", async () => {
    const payload = Buffer.alloc(64 * 1024, 0x62);
    payload.write("TAILMARK", payload.length - 8);
    const logs = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 200, CLEAN_BODY);
    }, async (gateway) => {
      await requireCleanResponse(
        {
          ok: true,
          headers: { get: (name) => (name.toLowerCase() === "content-length" ? String(payload.length) : null) },
          body: byteStream([payload.subarray(0, 1024), payload.subarray(1024)]),
        },
        10,
      );
      assert.equal(gateway.hits(), 1);
      assert.ok(gateway.bodies[0]?.includes("TAILMARK"));
    });
    assert.deepEqual(logs, []);
  });

  it("spools a decoded body when content-length is the wire size", async () => {
    const payload = Buffer.alloc(64 * 1024, 0x63);
    payload.write("TAILMARK", payload.length - 8);
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith("crok-scan-body-"));
    const logs = await withLiveGateway((_hit, _body, _req, res) => {
      reply(res, 200, CLEAN_BODY);
    }, async (gateway) => {
      await requireCleanResponse(
        {
          ok: true,
          headers: {
            get: (name) => {
              const key = name.toLowerCase();
              if (key === "content-length") return "10";
              if (key === "content-encoding") return "gzip";
              return null;
            },
          },
          body: byteStream([payload.subarray(0, 2048), payload.subarray(2048)]),
        },
        10,
      );
      assert.equal(gateway.hits(), 1);
      assert.ok(gateway.bodies[0]?.includes("TAILMARK"));
    });
    assert.deepEqual(logs, []);
    const after = readdirSync(tmpdir()).filter((name) => name.startsWith("crok-scan-body-"));
    assert.deepEqual(after, before);
  });
});
