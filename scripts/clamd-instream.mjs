// @ts-nocheck
/**
 * clamd INSTREAM client. Unix socket or LAN TCP. No HTTP, no cloud scanner.
 * Chunks are written from the caller's buffer. The file is not copied again.
 *
 */
import { createConnection } from "node:net";
import { createReadStream } from "node:fs";

const CHUNK = 64 * 1024;
const COMMAND = Buffer.from("zINSTREAM\0");
const PING = Buffer.from("zPING\0");
const ZERO = Buffer.alloc(4);

const FILE_INFECTED = "This file was rejected. The virus scan found a threat.";
const SCANNER_UNAVAILABLE = "Virus scanner unavailable. The file was not saved.";
const SCAN_TOO_LARGE = "This file is too large for the virus scan. It was not saved.";
const NOT_SET = "Virus scanner is not set up. Set CLAMAV_URL for the authenticated gateway, or CLAMD_SOCKET for a unix socket on this machine. Uploads are rejected until a scan is clean.";
const BAD_SOCKET = "CLAMD_SOCKET must be an absolute path on this machine. It is not a network address. Uploads stay closed.";
const TCP_REFUSAL = "CLAMD_HOST and CLAMD_PORT are not used. Unset them. Nothing is scanned over the network without authentication.";
const DOWN = "Virus scanner unavailable. clamd did not answer. Uploads are rejected.";
const UP = "clamd answering. Uploads are scanned before they are saved.";

/**
 * Unix socket on this machine only. CLAMD_HOST and CLAMD_PORT are refused so
 * nothing dials clamd on the network.
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ kind: "socket", path: string } | { kind: "bad", reason: string } | null}
 */
function clamdEndpoint(env) {
  if (String(env.CLAMD_HOST ?? "").trim() || String(env.CLAMD_PORT ?? "").trim()) {
    return { kind: "bad", reason: TCP_REFUSAL };
  }
  const sock = String(env.CLAMD_SOCKET ?? "").trim();
  if (!sock) return null;
  if (sock.startsWith("/") && sock.length < 108 && !/[\0\n\r]/.test(sock)) return { kind: "socket", path: sock };
  return { kind: "bad", reason: BAD_SOCKET };
}

function connect(endpoint) {
  return createConnection(endpoint.path);
}

function writeAll(sock, buf) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      sock.off("error", onError);
      sock.off("drain", onDrain);
      if (err) reject(err);
      else resolve();
    };
    const onError = (err) => finish(err);
    const onDrain = () => finish();
    sock.on("error", onError);
    if (sock.write(buf)) finish();
    else sock.once("drain", onDrain);
  });
}

function parseReply(reply) {
  const text = String(reply || "").replace(/\0+$/, "").trim();
  if (text === "stream: OK") return { result: "clean", detail: "" };
  if (/^stream: .+ FOUND$/.test(text)) return { result: "infected", detail: FILE_INFECTED };
  if (/size limit exceeded/i.test(text)) return { result: "unavailable", detail: SCAN_TOO_LARGE };
  return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
}

function timeoutFor(bytes) {
  const mb = Math.max(0, Number(bytes) || 0) / (1024 * 1024);
  return Math.min(600_000, Math.max(20_000, 15_000 + mb * 400));
}

/**
 * @param {AsyncIterable<Uint8Array>} source
 * @param {NodeJS.ProcessEnv} env
 * @param {number} timeoutMs
 */
function scanIterable(source, env, timeoutMs) {
  const endpoint = clamdEndpoint(env);
  if (!endpoint) return Promise.resolve({ result: "unavailable", detail: SCANNER_UNAVAILABLE });
  if (endpoint.kind === "bad") return Promise.resolve({ result: "unavailable", detail: endpoint.reason });
  const wait = timeoutMs > 0 ? timeoutMs : 20_000;
  return new Promise((resolve) => {
    let reply = "";
    let settled = false;
    const sock = connect(endpoint);
    const finish = (row) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(row);
    };
    const timer = setTimeout(() => finish({ result: "unavailable", detail: SCANNER_UNAVAILABLE }), wait);
    sock.on("error", () => finish({ result: "unavailable", detail: SCANNER_UNAVAILABLE }));
    sock.on("data", (chunk) => {
      reply += chunk.toString("utf8");
      if (reply.includes("\0")) finish(parseReply(reply));
    });
    sock.on("end", () => finish(parseReply(reply)));
    sock.on("connect", () => {
      void (async () => {
        try {
          await writeAll(sock, COMMAND);
          for await (const chunk of source) {
            const part = chunk instanceof Uint8Array ? chunk : Uint8Array.from(chunk);
            if (!part.byteLength) continue;
            const len = Buffer.allocUnsafe(4);
            len.writeUInt32BE(part.byteLength, 0);
            await writeAll(sock, len);
            await writeAll(sock, part);
          }
          await writeAll(sock, ZERO);
        } catch {
          finish({ result: "unavailable", detail: SCANNER_UNAVAILABLE });
        }
      })();
    });
  });
}

async function* bufferChunks(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  for (let i = 0; i < view.byteLength; i += CHUNK) {
    yield view.subarray(i, Math.min(i + CHUNK, view.byteLength));
  }
}

function scanBuffer(bytes, env = process.env, timeoutMs = 0) {
  const size = bytes?.byteLength || 0;
  return scanIterable(bufferChunks(bytes || new Uint8Array()), env, timeoutMs > 0 ? timeoutMs : timeoutFor(size));
}

function scanFile(filePath, env = process.env, timeoutMs = 0) {
  const stream = createReadStream(filePath, { highWaterMark: CHUNK });
  return scanIterable(stream, env, timeoutMs > 0 ? timeoutMs : 600_000);
}

function probeClamd(env = process.env, timeoutMs = 3000) {
  const endpoint = clamdEndpoint(env);
  if (!endpoint) return Promise.resolve({ ok: false, detail: NOT_SET });
  if (endpoint.kind === "bad") return Promise.resolve({ ok: false, detail: endpoint.reason });
  return new Promise((resolve) => {
    let reply = "";
    let settled = false;
    const sock = connect(endpoint);
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve({ ok, detail });
    };
    const timer = setTimeout(() => finish(false, DOWN), timeoutMs > 0 ? timeoutMs : 3000);
    sock.on("error", () => finish(false, DOWN));
    sock.on("data", (chunk) => {
      reply += chunk.toString("utf8");
      if (reply.includes("\0") || reply.includes("PONG")) finish(reply.includes("PONG"), reply.includes("PONG") ? UP : DOWN);
    });
    sock.on("end", () => finish(reply.includes("PONG"), reply.includes("PONG") ? UP : DOWN));
    sock.on("connect", () => {
      sock.write(PING);
    });
  });
}

export {
  FILE_INFECTED,
  SCANNER_UNAVAILABLE,
  SCAN_TOO_LARGE,
  NOT_SET,
  BAD_SOCKET,
  TCP_REFUSAL,
  DOWN,
  UP,
  clamdEndpoint,
  probeClamd,
  scanBuffer,
  scanFile,
  scanIterable,
  timeoutFor,
};
