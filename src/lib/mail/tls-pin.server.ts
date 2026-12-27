import { X509Certificate } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import type { Endpoint, PinnedCert } from "./tls-pin.ts";

/** Fingerprint and PEM of a DER certificate. */
export function pinFromDer(der: Uint8Array): PinnedCert {
  const x = new X509Certificate(der);
  return { sha256: x.fingerprint256, pem: x.toString() };
}

/** Fingerprint of a PEM certificate, or "" when it does not parse. */
export function fingerprintOfPem(pem: string): string {
  try {
    return new X509Certificate(pem).fingerprint256;
  } catch {
    return "";
  }
}

/**
 * Reads the certificate a mail server presents, without signing in.
 * IMAP: greeting, then "a1 STARTTLS". SMTP: greeting, EHLO, STARTTLS.
 * Implicit TLS ports go straight to the handshake. No user name or password
 * is ever written on this connection; it closes right after the handshake.
 */

const MAX_LINE_BYTES = 16 * 1024;

function readUntil(sock: net.Socket, done: (buf: string) => boolean, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => finish(new Error("The mail server did not answer in time.")), timeoutMs);
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("latin1");
      if (buf.length > MAX_LINE_BYTES) return finish(new Error("The mail server sent an unexpected reply."));
      if (done(buf)) finish(null);
    };
    const onErr = (e: Error) => finish(e);
    const onClose = () => finish(new Error("The mail server closed the connection."));
    function finish(err: Error | null) {
      clearTimeout(timer);
      sock.off("data", onData);
      sock.off("error", onErr);
      sock.off("close", onClose);
      if (err) reject(err);
      else resolve(buf);
    }
    sock.on("data", onData);
    sock.once("error", onErr);
    sock.once("close", onClose);
  });
}

const lines = (b: string) => b.split(/\r?\n/).filter(Boolean);
const smtpDone = (b: string) => b.endsWith("\n") && lines(b).some((l) => /^\d{3} /.test(l));
const smtpCode = (b: string) => Number(lines(b).find((l) => /^\d{3} /.test(l))?.slice(0, 3) ?? 0);

async function startTls(sock: net.Socket, proto: "imap" | "smtp", timeoutMs: number): Promise<void> {
  if (proto === "imap") {
    const hello = await readUntil(sock, (b) => b.includes("\n"), timeoutMs);
    if (!/^\* (OK|PREAUTH)/i.test(hello)) throw new Error("The IMAP server did not greet CROK.");
    sock.write("a1 STARTTLS\r\n");
    const reply = await readUntil(sock, (b) => /(^|\n)a1 /i.test(b) && b.endsWith("\n"), timeoutMs);
    if (!/(^|\n)a1 OK/i.test(reply)) throw new Error("The IMAP server refused STARTTLS.");
    return;
  }
  const hello = await readUntil(sock, smtpDone, timeoutMs);
  if (smtpCode(hello) !== 220) throw new Error("The SMTP server did not greet CROK.");
  sock.write("EHLO crok.invalid\r\n");
  const ehlo = await readUntil(sock, smtpDone, timeoutMs);
  if (smtpCode(ehlo) !== 250) throw new Error("The SMTP server refused EHLO.");
  sock.write("STARTTLS\r\n");
  const go = await readUntil(sock, smtpDone, timeoutMs);
  if (smtpCode(go) !== 220) throw new Error("The SMTP server refused STARTTLS.");
}

/** The certificate the server presents on this endpoint (fingerprint + PEM). */
export async function fetchServerCertificate(ep: Endpoint, proto: "imap" | "smtp", timeoutMs = 10_000): Promise<PinnedCert> {
  let plain: net.Socket | null = null;
  try {
    if (ep.security === "starttls") {
      plain = net.connect({ host: ep.host, port: ep.port });
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("CROK could not reach the mail server.")), timeoutMs);
        plain!.once("connect", () => (clearTimeout(t), resolve()));
        plain!.once("error", (e) => (clearTimeout(t), reject(e)));
      });
      await startTls(plain, proto, timeoutMs);
    }
    const secure = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("The TLS handshake did not finish in time.")), timeoutMs);
      // Reading the certificate is the point here, so the chain is not verified on this probe.
      // Nothing is sent over this connection, and it is closed right away.
      const s = tls.connect(
        plain ? { socket: plain, rejectUnauthorized: false } : { host: ep.host, port: ep.port, rejectUnauthorized: false },
        () => (clearTimeout(t), resolve(s)),
      );
      s.once("error", (e) => (clearTimeout(t), reject(e)));
    });
    const cert = secure.getPeerCertificate(false);
    secure.destroy();
    if (!cert?.raw) throw new Error("The mail server did not present a certificate.");
    return pinFromDer(cert.raw);
  } finally {
    plain?.destroy();
  }
}
