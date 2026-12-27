/**
 * TLS fingerprint pin for the Proxmox API.
 * The process default stays on. One socket skips the public CA check because
 * the hosts are self-signed, then the SHA-256 pin is checked before any
 * request byte, including the token, is written.
 */
import { X509Certificate } from "node:crypto";
import https from "node:https";
import tls from "node:tls";
import { normalizeFingerprint } from "./pipeline-core.ts";

export function fingerprintOf(cert: tls.PeerCertificate): string {
  if (cert.raw?.length) {
    try {
      return new X509Certificate(cert.raw).fingerprint256.replace(/:/g, "").toLowerCase();
    } catch {
      /* fall through to the field the handshake already computed */
    }
  }
  return normalizeFingerprint(cert.fingerprint256 ?? "");
}

export function pinFailure(cert: tls.PeerCertificate, expected: string): Error | undefined {
  const want = normalizeFingerprint(expected);
  const got = fingerprintOf(cert);
  if (want.length !== 64 || got !== want) {
    const err = new Error("TLS fingerprint mismatch");
    (err as NodeJS.ErrnoException).code = "FINGERPRINT_MISMATCH";
    return err;
  }
  return undefined;
}

export function pinnedRequest(
  url: string,
  fingerprint: string,
  init: { method?: string; headers?: Record<string, string>; timeoutMs?: number; body?: string } = {},
): Promise<{ status: number; body: string }> {
  if (https.globalAgent.options.rejectUnauthorized === false) {
    return Promise.reject(new Error("TLS fingerprint mismatch"));
  }
  const target = new URL(url);
  const agent = new https.Agent({ keepAlive: false, rejectUnauthorized: false, maxSockets: 1 });
  const connect = (
    options: tls.ConnectionOptions,
    callback: (err: Error | null, socket?: tls.TLSSocket) => void,
  ) => {
    const socket = tls.connect({
      host: options.host,
      port: Number(options.port || 443),
      servername: options.servername || options.host,
      rejectUnauthorized: false,
    });
    let settled = false;
    const finish = (err: Error | null, sock?: tls.TLSSocket) => {
      if (settled) return;
      settled = true;
      if (err) {
        socket.destroy();
        callback(err);
        return;
      }
      socket.removeAllListeners("error");
      callback(null, sock);
    };
    socket.once("error", (err) => finish(err));
    socket.once("secureConnect", () => {
      const mismatch = pinFailure(socket.getPeerCertificate(true), fingerprint);
      if (mismatch) finish(mismatch);
      else finish(null, socket);
    });
  };
  (agent as unknown as { createConnection: typeof connect }).createConnection = connect;
  const timeoutMs = init.timeoutMs ?? 8000;
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: init.method ?? "GET",
        headers: init.headers,
        agent,
        servername: target.hostname,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          agent.destroy();
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("error", (err) => {
      agent.destroy();
      reject(err);
    });
    req.on("timeout", () => {
      req.destroy(new Error("Proxmox timed out"));
    });
    req.end(init.body);
  });
}
