import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";
import tls from "node:tls";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mailTest, parseArgs, redact, resolveSmtp } from "./crok-mail-test.mjs";
import { resolveMail } from "../src/lib/system-mail-core.ts";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "crok-mail-test.mjs");
const SECRET = "crok-mail-secret-9f3a";
const DB_SECRET = "db-secret-zz";

test("args and env resolution match system mail, without the database", () => {
  assert.equal(parseArgs([]).status, 2);
  assert.equal(parseArgs(["--to"]).status, 2);
  assert.equal(parseArgs(["--to", "not-an-email"]).status, 2);
  assert.equal(parseArgs(["--to", "a@b.co"]).channel, "system");
  assert.equal(parseArgs(["--careers", "--to=a@b.co"]).channel, "careers");

  const systemEnv = {
    SYSTEM_SMTP_HOST: "smtp.example.com",
    SYSTEM_SMTP_PORT: "2525",
    SYSTEM_SMTP_USER: "mailer",
    SYSTEM_SMTP_PASS: SECRET,
    SYSTEM_MAIL_FROM: "CROK <desk@example.com>",
  };
  const system = resolveSmtp(systemEnv, "system");
  const viaCore = resolveMail("system", systemEnv);
  assert.equal(system.ok, true);
  assert.equal(viaCore.mode, "smtp");
  if (system.ok && viaCore.mode === "smtp") {
    assert.equal(system.smtp.host, viaCore.smtp.host);
    assert.equal(system.smtp.port, viaCore.smtp.port);
    assert.equal(system.smtp.user, viaCore.smtp.user);
    assert.equal(system.smtp.pass, viaCore.smtp.pass);
    assert.equal(system.smtp.from, viaCore.smtp.from);
  }
  assert.equal(resolveSmtp({}, "system").ok, false);

  const careersEnv = {
    CAREERS_MAIL_TRANSPORT: "smtp",
    CAREERS_SMTP_HOST: "mail.example.com",
    CAREERS_SMTP_USER: "careers",
    CAREERS_SMTP_PASS: SECRET,
    SYSTEM_SMTP_HOST: "smtp.example.com",
    SYSTEM_MAIL_FROM: "desk@example.com",
  };
  const careers = resolveSmtp(careersEnv, "careers");
  const careersCore = resolveMail("careers", careersEnv);
  assert.equal(careers.ok && careersCore.mode === "smtp" && careers.smtp.host, "mail.example.com");
  assert.equal(resolveSmtp({ SYSTEM_SMTP_HOST: "h.example.com", SYSTEM_MAIL_FROM: "a@b.co" }, "careers").ok, false);
  assert.match(redact(`535 bad ${SECRET}`, [SECRET]), /535 bad \*\*\*/);
  assert.doesNotMatch(redact(`535 bad ${SECRET}`, [SECRET]), new RegExp(SECRET));
});

function certs() {
  const dir = mkdtempSync(join(tmpdir(), "crok-mail-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", "/CN=localhost"]);
  return { dir, key, cert };
}

function startSmtp({ cert, key, failAuth = false }) {
  const certPem = readFileSync(cert);
  const keyPem = readFileSync(key);
  const seen = { auth: "", data: "", rcpt: "" };
  const server = net.createServer((sock) => {
    let buf = "";
    let dataMode = false;
    let current = sock;
    const send = (line) => current.write(line);

    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      if (dataMode) {
        if (!buf.includes("\r\n.\r\n")) return;
        seen.data = buf;
        dataMode = false;
        buf = "";
        send("250 queued\r\n");
        return;
      }
      while (buf.includes("\r\n")) {
        const i = buf.indexOf("\r\n");
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) send("250-localhost\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n");
        else if (upper === "STARTTLS") {
          send("220 ready\r\n");
          sock.removeListener("data", onData);
          current = new tls.TLSSocket(sock, { isServer: true, cert: certPem, key: keyPem });
          current.on("data", onData);
        } else if (upper.startsWith("AUTH PLAIN ")) {
          seen.auth = line.slice("AUTH PLAIN ".length);
          send(failAuth ? `535 denied ${SECRET}\r\n` : "235 ok\r\n");
        } else if (upper.startsWith("MAIL FROM")) send("250 ok\r\n");
        else if (upper.startsWith("RCPT TO")) {
          seen.rcpt = line;
          send("250 ok\r\n");
        } else if (upper === "DATA") {
          dataMode = true;
          send("354 go\r\n");
        } else if (upper === "QUIT") {
          send("221 bye\r\n");
          current.end();
        } else send("250 ok\r\n");
      }
    };
    sock.on("data", onData);
    send("220 localhost ESMTP\r\n");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, seen }));
  });
}

function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("crok mail test sends with SYSTEM_* and hides secrets", async () => {
  const { dir, key, cert } = certs();
  const smtp = await startSmtp({ cert, key });
  const env = {
    SYSTEM_SMTP_HOST: "127.0.0.1",
    SYSTEM_SMTP_PORT: String(smtp.port),
    SYSTEM_SMTP_USER: "mailer",
    SYSTEM_SMTP_PASS: SECRET,
    SYSTEM_MAIL_FROM: "CROK <desk@example.com>",
    MAIL_LAB_INSECURE: "true",
    DATABASE_URL: `postgres://crok:${DB_SECRET}@127.0.0.1/crok`,
    CAREERS_SMTP_PASS: "careers-secret-should-not-leak",
  };
  try {
    const run = await runCli(["--to", "ops@example.com"], env);
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /Sent to ops@example.com/);
    assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, new RegExp(`${SECRET}|${DB_SECRET}|careers-secret`));
    const auth = Buffer.from(smtp.seen.auth, "base64").toString("utf8");
    assert.equal(auth, `\0mailer\0${SECRET}`);
    assert.match(smtp.seen.data, /CROK system mail test/);
    assert.match(smtp.seen.data, /This is a test from CROK/);
  } finally {
    smtp.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SMTP errors are printed without the password", async () => {
  const { dir, key, cert } = certs();
  const smtp = await startSmtp({ cert, key, failAuth: true });
  try {
    const run = await runCli(["--to", "ops@example.com"], {
      SYSTEM_SMTP_HOST: "127.0.0.1",
      SYSTEM_SMTP_PORT: String(smtp.port),
      SYSTEM_SMTP_USER: "mailer",
      SYSTEM_SMTP_PASS: SECRET,
      SYSTEM_MAIL_FROM: "CROK <desk@example.com>",
      MAIL_LAB_INSECURE: "true",
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /SMTP error/);
    assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, new RegExp(SECRET));
  } finally {
    smtp.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--careers uses CAREERS_* and a missing address is a usage error", async () => {
  const missing = await runCli(["--to"], { SYSTEM_SMTP_PASS: SECRET });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /usage: crok mail test/);
  assert.doesNotMatch(`${missing.stdout}\n${missing.stderr}`, new RegExp(SECRET));

  const unset = await mailTest({ argv: ["--to", "ops@example.com"], env: { SYSTEM_SMTP_PASS: SECRET } });
  assert.equal(unset.status, 1);
  assert.match(unset.text, /SYSTEM_SMTP_HOST/);
  assert.doesNotMatch(unset.text, new RegExp(SECRET));

  const { dir, key, cert } = certs();
  const smtp = await startSmtp({ cert, key });
  try {
    const run = await runCli(["--careers", "--to", "person@example.com"], {
      SYSTEM_SMTP_HOST: "127.0.0.1",
      SYSTEM_SMTP_PORT: "1",
      SYSTEM_SMTP_USER: "system-user",
      SYSTEM_SMTP_PASS: "system-secret-should-stay",
      SYSTEM_MAIL_FROM: "CROK <desk@example.com>",
      CAREERS_MAIL_TRANSPORT: "smtp",
      CAREERS_SMTP_HOST: "127.0.0.1",
      CAREERS_SMTP_PORT: String(smtp.port),
      CAREERS_SMTP_USER: "careers-user",
      CAREERS_SMTP_PASS: SECRET,
      CAREERS_MAIL_FROM: "CROK Careers <careers@example.com>",
      MAIL_LAB_INSECURE: "true",
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /Sent to person@example.com/);
    const auth = Buffer.from(smtp.seen.auth, "base64").toString("utf8");
    assert.equal(auth, `\0careers-user\0${SECRET}`);
    assert.match(smtp.seen.data, /CROK careers mail test/);
    assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, new RegExp(`${SECRET}|system-secret-should-stay`));
  } finally {
    smtp.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
