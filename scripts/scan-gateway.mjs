// @ts-nocheck
/**
 * Authenticated clamav-rest client. HTTPS, bearer, and a pinned CA.
 * Bytes and files are written from the caller's buffer or from disk, not copied first.
 * A stream keeps its chunks until the verdict so the same body can be sent again.
 * A gateway 502/503 or a dropped connection is posted once more after a short wait.
 * A refused or unreachable gateway is posted once more after about 2 seconds.
 * A 4xx, a scan verdict, a length mismatch, and a client deadline are not retried.
 * The body is never written past the length declared in Content-Length.
 * CLAMD_HOST and CLAMD_PORT are refused. A unix socket stays in clamd-instream.mjs.
 */
import http from "node:http";
import https from "node:https";
import { randomBytes } from "node:crypto";
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clamdEndpoint, probeClamd, scanBuffer, scanFile as scanSocketFile, scanIterable, timeoutFor } from "./clamd-instream.mjs";

const FILE_INFECTED = "This file was rejected. The virus scan found a threat.";
const SCANNER_UNAVAILABLE = "Virus scanner unavailable. The file was not saved.";
const SCAN_TIMED_OUT = "Virus scan timed out. Try again.";
const SCANNER_TRY_AGAIN = "Virus scanner unavailable. Try again.";
const FILE_DEADLINE_FLOOR_MS = 300_000;
const FILE_DEADLINE_CAP_MS = 2_400_000;
const FILE_DEADLINE_PER_MIB_MS = 5_000;
const UNREACHABLE_RETRY_MS = 2_000;
const UP = "Authenticated scanner answering. Uploads are scanned before they are saved.";
const DOWN = "Virus scanner unavailable. The authenticated scanner did not answer. Uploads are rejected.";
const NOT_SET = "Virus scanner is not set up. Set CLAMAV_URL for the authenticated gateway, or CLAMD_SOCKET for a unix socket on this machine. Uploads are rejected until a scan is clean.";
const PLAIN_HTTP = "CLAMAV_URL is plain http to a host that is not loopback. The scanner is not off. Use https. Plain http is allowed only for loopback, and files stay closed until a scan is clean.";
const CA_UNREADABLE = "CLAMAV_CA_FILE cannot be read. Uploads stay closed.";

function loopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function scanUrlRefusal(url) {
  if (!String(url || "").trim()) return null;
  try {
    const u = new URL(String(url).trim());
    if (u.protocol !== "http:") return null;
    if (loopbackHost(u.hostname)) return null;
    return PLAIN_HTTP;
  } catch {
    return null;
  }
}

function scanUrlAllowed(url, token) {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol === "http:") {
      if (String(token || "").trim()) return false;
      return loopbackHost(u.hostname);
    }
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

function clamavScanUrl(url) {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || path === "/scan" || path === "/v2/scan") u.pathname = "/v2/scan";
  return u.toString();
}

/** Bearer only. Cloudflare Access headers are not sent to the scanner. */
function scannerHeaders(env, _scannerUrl) {
  const headers = {};
  const token = String(env.CLAMAV_TOKEN ?? "").trim();
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function readCa(path) {
  if (!path) return undefined;
  let pem = "";
  try {
    if (!statSync(path).isFile()) throw new Error("not a file");
    pem = readFileSync(path, "utf8");
  } catch {
    throw new Error(CA_UNREADABLE);
  }
  if (!pem.includes("BEGIN CERTIFICATE")) throw new Error(CA_UNREADABLE);
  return pem;
}

function parts(filename) {
  const boundary = `----crok-clamav-${randomBytes(12).toString("hex")}`;
  const name = (String(filename || "file").split(/[\\/]/).pop() || "file").replace(/[\r\n"]/g, "_").slice(0, 180) || "file";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return { boundary, head, tail };
}

function writeAll(req, buf) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      req.off("error", onError);
      req.off("drain", onDrain);
      if (err) reject(err);
      else resolve();
    };
    const onError = (err) => finish(err);
    const onDrain = () => finish();
    req.on("error", onError);
    if (req.write(buf)) finish();
    else req.once("drain", onDrain);
  });
}

function postBody({ url, headers, ca, boundary, head, tail, contentLength, deadlineMs, writeBody }) {
  const u = new URL(url);
  const isHttps = u.protocol === "https:";
  const hostname = u.hostname.startsWith("[") ? u.hostname.slice(1, -1) : u.hostname;
  const options = {
    hostname,
    port: u.port || (isHttps ? 443 : 80),
    path: `${u.pathname}${u.search}`,
    method: "POST",
    headers: {
      ...headers,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...(contentLength != null ? { "content-length": String(contentLength) } : {}),
    },
  };
  if (isHttps && !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) && !hostname.includes(":")) options.servername = hostname;
  if (isHttps && ca) options.ca = ca;
  const lib = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const req = lib.request(options, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 1_000_000) {
          req.destroy(new Error("scanner response is too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => finish(undefined, { status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    const timer = setTimeout(() => req.destroy(deadlineError()), deadlineMs > 0 ? deadlineMs : 20_000);
    req.on("error", (err) => finish(err));
    void (async () => {
      try {
        await writeAll(req, head);
        await writeBody(req);
        await writeAll(req, tail);
        req.end();
      } catch (err) {
        finish(err);
        req.destroy();
      }
    })();
  });
}

/** Write an in-memory file as multipart without copying it into a second buffer. */
function postMultipartBytes({ url, headers, ca, filename, bytes, deadlineMs }) {
  const { boundary, head, tail } = parts(filename);
  const view = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  return postBody({
    url,
    headers,
    ca,
    boundary,
    head,
    tail,
    contentLength: head.length + view.byteLength + tail.length,
    deadlineMs,
    writeBody: async (req) => {
      const chunk = 64 * 1024;
      for (let i = 0; i < view.byteLength; i += chunk) {
        await writeAll(req, view.subarray(i, Math.min(i + chunk, view.byteLength)));
      }
    },
  });
}

function lengthError(message) {
  const err = new Error(message);
  err.code = "SCAN_LENGTH";
  return err;
}

/** Stream a known-length body. Stop before a chunk would pass the declared length. */
function postMultipartSource({ url, headers, ca, filename, source, byteLength, deadlineMs }) {
  const { boundary, head, tail } = parts(filename);
  const declared = Number(byteLength);
  return postBody({
    url,
    headers,
    ca,
    boundary,
    head,
    tail,
    contentLength: head.length + declared + tail.length,
    deadlineMs,
    writeBody: async (req) => {
      if (!Number.isSafeInteger(declared) || declared < 0) throw lengthError("short upload");
      let seen = 0;
      for await (const chunk of source) {
        const view = chunk instanceof Uint8Array ? chunk : Uint8Array.from(chunk);
        if (!view.byteLength) continue;
        if (seen + view.byteLength > declared) throw lengthError("long upload");
        await writeAll(req, view);
        seen += view.byteLength;
      }
      if (seen !== declared) throw lengthError("short upload");
    },
  });
}

/** Stream a file from disk. The length is known, so the request is not buffered whole. */
function postMultipartFile({ url, headers, ca, filename, filePath, deadlineMs }) {
  const { boundary, head, tail } = parts(filename);
  const size = statSync(filePath).size;
  return postBody({
    url,
    headers,
    ca,
    boundary,
    head,
    tail,
    contentLength: head.length + size + tail.length,
    deadlineMs,
    writeBody: async (req) => {
      const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
      for await (const chunk of stream) await writeAll(req, chunk);
    },
  });
}

function interpret(status, body) {
  const text = String(body || "").trim();
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      if (items.some((item) => String(item?.Status || "").toUpperCase() === "FOUND")) return "infected";
      if (status === 200 && items.length > 0 && items.every((item) => String(item?.Status || "").toUpperCase() === "OK")) return "clean";
    } catch {
      /* not JSON */
    }
  }
  if (status === 406) return "infected";
  return "error";
}

function gatewayTarget(env) {
  const endpoint = clamdEndpoint(env);
  if (endpoint?.kind === "bad") return { kind: "bad", reason: endpoint.reason };
  if (endpoint?.kind === "socket") return endpoint;
  const url = String(env.CLAMAV_URL ?? "").trim();
  const refusal = scanUrlRefusal(url);
  if (refusal) return { kind: "bad", reason: refusal };
  const token = String(env.CLAMAV_TOKEN ?? "").trim();
  if (!scanUrlAllowed(url, token)) return { kind: "off" };
  let ca;
  try {
    ca = readCa(String(env.CLAMAV_CA_FILE ?? "").trim() || undefined);
  } catch (err) {
    return { kind: "bad", reason: err.message || CA_UNREADABLE };
  }
  return { kind: "https", url: clamavScanUrl(url), headers: scannerHeaders(env, url), ca };
}

function rowFromHttp(status, body) {
  const result = interpret(status, body);
  if (result === "clean") return { result: "clean", detail: "" };
  if (result === "infected") return { result: "infected", detail: FILE_INFECTED };
  return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
}

const RETRY_AFTER_MS = 500;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deadlineError() {
  const err = new Error("timeout");
  err.code = "FileScanTimeout";
  err.name = "FileScanTimeout";
  return err;
}

/** The scan client's own deadline, or an abort of that request. Not a refused connect. */
function deadlineAbort(err) {
  if (!err) return false;
  const code = String(err.code || "");
  const name = String(err.name || "");
  if (code === "FileScanTimeout" || name === "FileScanTimeout" || name === "AbortError" || name === "TimeoutError") return true;
  if (code === "ABORT_ERR" || code === "UND_ERR_ABORTED") return true;
  return err.message === "timeout";
}

/** The gateway never accepted the connection. One retry, then a distinct message. */
function unreachableError(err) {
  if (!err || deadlineAbort(err) || err.code === "SCAN_LENGTH") return false;
  const code = String(err.code || "");
  if (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "EHOSTUNREACH" ||
    code === "ENETUNREACH" ||
    code === "EADDRNOTAVAIL"
  ) {
    return true;
  }
  return /\b(ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)\b/.test(String(err.message || ""));
}

function scanClientFailure(err) {
  if (deadlineAbort(err)) return { result: "unavailable", detail: SCAN_TIMED_OUT, code: "FileScanTimeout" };
  if (unreachableError(err)) return { result: "unavailable", detail: SCANNER_TRY_AGAIN, code: "FileScanUnavailable" };
  return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
}

function retryableDisconnect(err) {
  if (!err || deadlineAbort(err) || err.code === "SCAN_LENGTH") return false;
  if (err.message === "short upload" || err.message === "long upload") return false;
  if (unreachableError(err)) return false;
  if (err.message === "socket hang up") return true;
  const code = String(err.code || "");
  return code === "ECONNRESET" || code === "ECONNABORTED" || code === "EPIPE" || code === "ERR_STREAM_PREMATURE_CLOSE";
}

/** A Status of OK or FOUND is a verdict. An error object from the gateway is not. */
function explicitScanVerdict(status, body) {
  if (interpret(status, body) !== "error") return true;
  const text = String(body || "").trim();
  if (!text.startsWith("[") && !text.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items.some((item) => String(item?.Status || "").trim() !== "");
  } catch {
    return false;
  }
}

function deadlineSpent(started, deadlineMs) {
  return deadlineMs > 0 && Date.now() - started >= deadlineMs;
}

function logRetry(why) {
  console.error(`[scan-gateway] retrying once after ${why}`);
}

/**
 * One more POST after a gateway 502/503 or a dropped connection.
 * A refused or unreachable gateway is posted once more after about 2 seconds.
 * 4xx (including 401, 403, and 413), a scan verdict, and a spent deadline are final.
 * A client deadline is not retried. `ready` is false when the body cannot be sent again.
 */
async function withGatewayRetry(send, deadlineMs, ready = () => true) {
  const started = Date.now();
  const again = async (why) => {
    if (deadlineSpent(started, deadlineMs) || !ready()) return null;
    logRetry(why);
    await wait(RETRY_AFTER_MS);
    return send();
  };
  try {
    const res = await send();
    if (res.status !== 502 && res.status !== 503) return res;
    if (explicitScanVerdict(res.status, res.body)) return res;
    return (await again(String(res.status))) || res;
  } catch (err) {
    if (unreachableError(err)) {
      if (!ready()) throw err;
      logRetry(err.code || "unreachable");
      await wait(UNREACHABLE_RETRY_MS);
      return send();
    }
    if (!retryableDisconnect(err)) throw err;
    const res = await again(err.code || "disconnect");
    if (!res) throw err;
    return res;
  }
}

/** Keep each stream chunk so one gateway failure can send the same body again. */
function streamTape(source) {
  const saved = [];
  let filled = false;
  return {
    ready: () => filled,
    open() {
      if (filled) {
        return (async function* () {
          for (const chunk of saved) yield chunk;
        })();
      }
      return (async function* () {
        for await (const chunk of source) {
          const view = Buffer.from(chunk instanceof Uint8Array ? chunk : Uint8Array.from(chunk));
          saved.push(view);
          yield view;
        }
        filled = true;
      })();
    },
  };
}

async function scanGatewayBytes(bytes, filename, env = process.env, deadlineMs = 0) {
  const wait = deadlineMs > 0 ? deadlineMs : gatewayFileDeadline(bytes?.byteLength || 0, env);
  const target = gatewayTarget(env);
  if (target.kind === "bad") return { result: "unavailable", detail: target.reason };
  if (target.kind === "socket") {
    const row = await scanBuffer(bytes, env, wait);
    return row.result === "clean" ? row : row.result === "infected" ? { result: "infected", detail: FILE_INFECTED } : { result: "unavailable", detail: row.detail || SCANNER_UNAVAILABLE };
  }
  if (target.kind !== "https") return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
  try {
    const res = await withGatewayRetry(
      () => postMultipartBytes({ url: target.url, headers: target.headers, ca: target.ca, filename, bytes, deadlineMs: wait }),
      wait,
    );
    return rowFromHttp(res.status, res.body);
  } catch (err) {
    return scanClientFailure(err);
  }
}

async function scanGatewayStream(source, filename, byteLength, env = process.env, deadlineMs = 0) {
  const target = gatewayTarget(env);
  if (target.kind === "bad") return { result: "unavailable", detail: target.reason };
  if (target.kind === "socket") return scanIterable(source, env, deadlineMs > 0 ? deadlineMs : timeoutFor(byteLength));
  if (target.kind !== "https") return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
  const wait = deadlineMs > 0 ? deadlineMs : gatewayFileDeadline(byteLength, env);
  const tape = streamTape(source);
  try {
    const res = await withGatewayRetry(
      () =>
        postMultipartSource({
          url: target.url,
          headers: target.headers,
          ca: target.ca,
          filename: filename || "upload",
          source: tape.open(),
          byteLength,
          deadlineMs: wait,
        }),
      wait,
      tape.ready,
    );
    return rowFromHttp(res.status, res.body);
  } catch (err) {
    return scanClientFailure(err);
  }
}

/**
 * At least 300s, about 5s per MiB, at most 2400s.
 * 2400s stays under the gateway's 2700s timeout.
 * CLAMAV_FILE_TIMEOUT_MS replaces that wait when it is an integer from 1000 through 2400000.
 */
function configuredFileDeadline(env) {
  const raw = String(env?.CLAMAV_FILE_TIMEOUT_MS ?? "").trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1_000 || n > FILE_DEADLINE_CAP_MS) return 0;
  return n;
}

function gatewayFileDeadline(bytes, env = process.env) {
  const set = configuredFileDeadline(env);
  if (set > 0) return set;
  const mb = Math.ceil(Math.max(0, Number(bytes) || 0) / (1024 * 1024));
  return Math.min(FILE_DEADLINE_CAP_MS, Math.max(FILE_DEADLINE_FLOOR_MS, mb * FILE_DEADLINE_PER_MIB_MS));
}

async function scanGatewayFile(filePath, env = process.env, deadlineMs = 0) {
  const target = gatewayTarget(env);
  if (target.kind === "bad") return { result: "unavailable", detail: target.reason };
  if (target.kind === "socket") return scanSocketFile(filePath, env, deadlineMs);
  if (target.kind !== "https") return { result: "unavailable", detail: SCANNER_UNAVAILABLE };
  const wait = deadlineMs > 0 ? deadlineMs : gatewayFileDeadline(statSync(filePath).size, env);
  try {
    const res = await withGatewayRetry(
      () =>
        postMultipartFile({
          url: target.url,
          headers: target.headers,
          ca: target.ca,
          filename: filePath.split(/[\\/]/).pop() || "file",
          filePath,
          deadlineMs: wait,
        }),
      wait,
    );
    return rowFromHttp(res.status, res.body);
  } catch (err) {
    return scanClientFailure(err);
  }
}

/**
 * The decoded length is not known until the source is read. Write it to a
 * temp file, scan that file, and remove the directory when the scan returns.
 */
async function scanGatewaySpool(source, filename, env = process.env, deadlineMs = 0) {
  const dir = mkdtempSync(join(tmpdir(), "crok-scan-body-"));
  const name = (String(filename || "upload").split(/[\\/]/).pop() || "upload").replace(/[\r\n"]/g, "_").slice(0, 180) || "upload";
  const filePath = join(dir, name);
  try {
    const fh = await open(filePath, "w");
    try {
      for await (const chunk of source) {
        const view = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
        if (view.byteLength) await fh.write(view);
      }
    } finally {
      await fh.close();
    }
    return await scanGatewayFile(filePath, env, deadlineMs);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Doctor and Diagnostics. Names only. Values are not included. */
async function probeScanner(env = process.env, timeoutMs = 5000) {
  const target = gatewayTarget(env);
  if (target.kind === "bad") return { ok: false, detail: target.reason };
  if (target.kind === "off") return { ok: false, detail: NOT_SET };
  if (target.kind === "socket") {
    const ping = await probeClamd(env, timeoutMs);
    return ping.ok ? { ok: true, detail: UP } : { ok: false, detail: DOWN };
  }
  const row = await scanGatewayBytes(Buffer.from("crok"), "crok.txt", env, timeoutMs);
  if (row.result === "clean") return { ok: true, detail: UP };
  return { ok: false, detail: row.detail || DOWN };
}

export {
  CA_UNREADABLE,
  DOWN,
  FILE_INFECTED,
  NOT_SET,
  PLAIN_HTTP,
  SCANNER_TRY_AGAIN,
  SCANNER_UNAVAILABLE,
  SCAN_TIMED_OUT,
  UP,
  gatewayFileDeadline,
  scanClientFailure,
  gatewayTarget,
  postMultipartBytes,
  postMultipartFile,
  probeScanner,
  scanGatewayBytes,
  scanGatewayFile,
  scanGatewaySpool,
  scanGatewayStream,
  scannerHeaders,
};
