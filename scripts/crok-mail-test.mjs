#!/usr/bin/env node
/**
 * crok mail test --to ADDR [--careers]
 *
 * The crok CLI loads /etc/crok/crok.env and then /etc/crok/env.d/*.env before
 * starting this script (same order as systemd). This sends one short message
 * with the SYSTEM_* SMTP settings, or CAREERS_* when --careers is set.
 * It prints one line and never prints passwords, usernames, or the auth token.
 */
import net from "node:net";
import tls from "node:tls";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const SMTP_TIMEOUT_MS = 20000;
const USAGE = "usage: crok mail test --to ADDR [--careers]";

function val(env, key) {
  const v = env[key];
  return typeof v === "string" && v.trim() ? v.trim() : "";
}

function portOf(raw, fallback = 587) {
  const n = Number(raw || fallback);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

export function mailbox(from) {
  const f = String(from ?? "").trim();
  if (!f || /[\r\n]/.test(f)) return "";
  const wrapped = /<([^>]+)>\s*$/.exec(f);
  const addr = (wrapped ? wrapped[1] : f).trim();
  return EMAIL.test(addr) ? addr : "";
}

export function parseArgs(argv) {
  let to = "";
  let careers = false;
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    if (a === "--careers") careers = true;
    else if (a === "--to") {
      const v = rest.shift();
      if (!v || v.startsWith("-")) return { ok: false, status: 2, text: USAGE };
      to = v;
    } else if (a.startsWith("--to=")) to = a.slice("--to=".length);
    else return { ok: false, status: 2, text: USAGE };
  }
  if (!to) return { ok: false, status: 2, text: USAGE };
  if (!EMAIL.test(to) || /[\r\n]/.test(to)) return { ok: false, status: 2, text: "crok mail test: --to needs an email address" };
  return { ok: true, to, channel: careers ? "careers" : "system" };
}

/** Env-only SMTP settings. Matches system mail for SYSTEM_* and CAREERS_*, and does not read the database. */
export function resolveSmtp(env, channel) {
  if (channel === "careers") {
    if (val(env, "CAREERS_MAIL_TRANSPORT") !== "smtp") {
      return { ok: false, reason: "Careers mail isn't set to SMTP. Set CAREERS_MAIL_TRANSPORT=smtp in /etc/crok/env.d/mail.env." };
    }
    const user = val(env, "CAREERS_SMTP_USER");
    const pass = val(env, "CAREERS_SMTP_PASS");
    if (!user || !pass) {
      return { ok: false, reason: "Careers mail isn't set up. Set CAREERS_SMTP_USER and CAREERS_SMTP_PASS in /etc/crok/env.d/mail.env." };
    }
    const from = val(env, "CAREERS_MAIL_FROM") || "CROK Careers <careers@crok.us.com>";
    if (!mailbox(from)) return { ok: false, reason: "CAREERS_MAIL_FROM is not an email address." };
    return {
      ok: true,
      smtp: {
        host: val(env, "CAREERS_SMTP_HOST") || "smtp-relay.brevo.com",
        port: portOf(val(env, "CAREERS_SMTP_PORT")),
        user,
        pass,
        from,
      },
    };
  }
  const host = val(env, "SYSTEM_SMTP_HOST");
  const from = val(env, "SYSTEM_MAIL_FROM");
  if (!host || !from) {
    return { ok: false, reason: "System mail isn't set up. Set SYSTEM_SMTP_HOST and SYSTEM_MAIL_FROM in /etc/crok/env.d/mail.env." };
  }
  if (!mailbox(from)) return { ok: false, reason: "SYSTEM_MAIL_FROM is not an email address." };
  const user = val(env, "SYSTEM_SMTP_USER");
  return {
    ok: true,
    smtp: {
      host,
      port: portOf(val(env, "SYSTEM_SMTP_PORT")),
      user: user || undefined,
      pass: user ? val(env, "SYSTEM_SMTP_PASS") : undefined,
      from,
    },
  };
}

export function redact(text, secrets) {
  let out = String(text ?? "");
  const list = [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 4))];
  list.sort((a, b) => b.length - a.length);
  for (const secret of list) out = out.split(secret).join("***");
  return out.replace(/\s+/g, " ").trim().slice(0, 300);
}

function lineReader(socket) {
  let buf = "";
  const queue = [];
  let pending = null;
  let dead = null;

  const fail = (err) => {
    dead = err instanceof Error ? err : new Error(String(err));
    if (pending) {
      const reject = pending.reject;
      pending = null;
      reject(dead);
    }
  };

  const responseReady = () => queue.some((line) => /^\d{3} /.test(line));

  const flush = () => {
    if (!pending || !responseReady()) return;
    const out = [];
    while (queue.length) {
      const line = queue.shift();
      out.push(line);
      if (/^\d{3} /.test(line)) break;
    }
    const resolve = pending.resolve;
    pending = null;
    resolve(out.join("\n"));
  };

  const push = (chunk) => {
    buf += chunk.toString("utf8");
    while (buf.includes("\n")) {
      const i = buf.indexOf("\n");
      let line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      queue.push(line);
    }
    flush();
  };

  socket.on("data", push);
  socket.on("error", fail);
  socket.on("end", () => {
    if (buf.trim()) queue.push(buf);
    buf = "";
    flush();
    if (pending) fail(new Error("SMTP connection closed"));
  });

  return function readResponse() {
    if (dead && !responseReady()) return Promise.reject(dead);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending = null;
        reject(new Error("SMTP timeout"));
      }, SMTP_TIMEOUT_MS);
      pending = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      flush();
    });
  };
}

function serverName(host) {
  return net.isIP(host) ? undefined : host;
}

function openSocket(host, port, secure, rejectUnauthorized) {
  const socket = secure
    ? tls.connect({ host, port, servername: serverName(host), rejectUnauthorized })
    : net.connect({ host, port });
  // Attach the reader before the connect event so a greeting already in flight is kept.
  const read = lineReader(socket);
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    socket.once("error", onError);
    socket.once(secure ? "secureConnect" : "connect", () => {
      socket.removeListener("error", onError);
      resolve({ socket, read });
    });
  });
}

function startTls(socket, host, rejectUnauthorized) {
  return new Promise((resolve, reject) => {
    socket.removeAllListeners("data");
    socket.removeAllListeners("error");
    socket.removeAllListeners("end");
    const secure = tls.connect({ socket, servername: serverName(host), rejectUnauthorized }, () => resolve(secure));
    secure.once("error", reject);
  });
}

function expectCode(reply, ok) {
  const code = String(reply || "").slice(0, 3);
  if (!ok(code)) throw new Error(String(reply || "SMTP error").replace(/\s+/g, " ").slice(0, 300));
  return reply;
}

async function command(socket, read, line) {
  await new Promise((resolve, reject) => {
    socket.write(`${line}\r\n`, (err) => (err ? reject(err) : resolve()));
  });
  return read();
}

function buildMessage({ from, to, subject, text }) {
  const body = String(text).replace(/\r?\n/g, "\n").split("\n").map((line) => (line.startsWith(".") ? `.${line}` : line)).join("\r\n");
  return [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", body, ".", ""].join("\r\n");
}

export async function sendSmtp(cfg) {
  const secure = cfg.port === 465;
  const rejectUnauthorized = cfg.rejectUnauthorized !== false;
  let { socket, read } = await openSocket(cfg.host, cfg.port, secure, rejectUnauthorized);
  socket.setTimeout(SMTP_TIMEOUT_MS, () => socket.destroy(new Error("SMTP timeout")));
  try {
    expectCode(await read(), (code) => code.startsWith("2"));
    let ehlo = await command(socket, read, "EHLO crok.us.com");
    expectCode(ehlo, (code) => code.startsWith("2"));
    if (!secure) {
      if (!/STARTTLS/i.test(ehlo)) throw new Error("SMTP server does not offer STARTTLS");
      expectCode(await command(socket, read, "STARTTLS"), (code) => code.startsWith("2"));
      socket = await startTls(socket, cfg.host, rejectUnauthorized);
      socket.setTimeout(SMTP_TIMEOUT_MS, () => socket.destroy(new Error("SMTP timeout")));
      read = lineReader(socket);
      ehlo = await command(socket, read, "EHLO crok.us.com");
      expectCode(ehlo, (code) => code.startsWith("2"));
    }
    if (cfg.user) {
      const token = Buffer.from(`\0${cfg.user}\0${cfg.pass ?? ""}`, "utf8").toString("base64");
      const reply = await command(socket, read, `AUTH PLAIN ${token}`);
      if (String(reply).startsWith("334")) expectCode(await command(socket, read, token), (code) => code.startsWith("2"));
      else expectCode(reply, (code) => code.startsWith("2"));
    }
    const from = mailbox(cfg.from);
    if (!from) throw new Error("From address is not an email address");
    expectCode(await command(socket, read, `MAIL FROM:<${from}>`), (code) => code.startsWith("2"));
    expectCode(await command(socket, read, `RCPT TO:<${cfg.to}>`), (code) => code.startsWith("2"));
    expectCode(await command(socket, read, "DATA"), (code) => code.startsWith("3"));
    await new Promise((resolve, reject) => {
      socket.write(buildMessage(cfg), (err) => (err ? reject(err) : resolve()));
    });
    expectCode(await read(), (code) => code.startsWith("2"));
    try { await command(socket, read, "QUIT"); } catch { /* the message already landed */ }
  } finally {
    socket.destroy();
  }
}

export async function mailTest({ argv, env, send }) {
  const args = parseArgs(argv);
  if (!args.ok) return { status: args.status, text: args.text };
  const resolved = resolveSmtp(env, args.channel);
  if (!resolved.ok) return { status: 1, text: resolved.reason };
  const smtp = resolved.smtp;
  const secrets = [smtp.user, smtp.pass, val(env, "SYSTEM_SMTP_USER"), val(env, "SYSTEM_SMTP_PASS"), val(env, "CAREERS_SMTP_USER"), val(env, "CAREERS_SMTP_PASS")];
  const deliver = send ?? sendSmtp;
  const subject = args.channel === "careers" ? "CROK careers mail test" : "CROK system mail test";
  const text = args.channel === "careers"
    ? "This is a test from CROK. Careers mail can reach this address."
    : "This is a test from CROK. System mail can reach this address.";
  try {
    await deliver({ ...smtp, to: args.to, subject, text, rejectUnauthorized: env.MAIL_LAB_INSECURE !== "true" });
    return { status: 0, text: `Sent to ${args.to}.` };
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err), secrets);
    return { status: 1, text: message.startsWith("SMTP") ? message : `SMTP error: ${message}` };
  }
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const result = await mailTest({ argv: process.argv.slice(2), env: process.env });
  if (result.status === 0) console.log(result.text);
  else console.error(result.text);
  process.exit(result.status);
}
