/**
 * Proton Mail Bridge certificate pin: first pin (trust on first use), match,
 * and mismatch. The mismatch cases prove the client stops at the TLS
 * handshake: the fake server never receives LOGIN or AUTH.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { after, before, describe, it } from "node:test";
import nodemailer from "nodemailer";
import { PGlite } from "@electric-sql/pglite";
import { randomBytes } from "node:crypto";
import { applyMailTables } from "./apply-mail-tables.ts";
import { loadSettings, saveBridgePin, saveSettings, type ImapConfig, type Query, type Sealer } from "./settings-core.ts";
import { openSecret, sealSecret } from "./vault.server.ts";
import { ImapAdapter, tlsOptions } from "./adapters/imap.server.ts";
import {
  PIN_MISMATCH,
  PIN_MISSING,
  PIN_REPIN_NEEDED,
  checkPinnedCertificate,
  fingerprintsMatch,
  isPinFailure,
  normalizeFingerprint,
  pinProblem,
  planPinOnSave,
  validBridgePin,
  type BridgePin,
  type PinnedCert,
} from "./tls-pin.ts";
import { fetchServerCertificate, fingerprintOfPem, pinFromDer } from "./tls-pin.server.ts";

type KeyCert = { key: string; cert: string; pin: PinnedCert };

let dir = "";
let bridgeA: KeyCert;
let bridgeB: KeyCert;

function makeCert(name: string): KeyCert {
  // Shaped like Proton Mail Bridge's own certificate: self-signed, CA:TRUE, names 127.0.0.1 only.
  const cnf = join(dir, name + ".cnf");
  writeFileSync(
    cnf,
    "[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=127.0.0.1\n[v3]\n" +
      "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n" +
      "extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n",
  );
  const key = join(dir, name + ".key");
  const crt = join(dir, name + ".crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-keyout", key, "-out", crt, "-days", "2", "-nodes", "-config", cnf], { stdio: "ignore" });
  const cert = readFileSync(crt, "utf8");
  return { key: readFileSync(key, "utf8"), cert, pin: { sha256: fingerprintOfPem(cert), pem: cert } };
}

/** A tiny IMAP server: STARTTLS, then LOGIN. Records whether a sign-in ever arrived. */
function fakeImap(kc: KeyCert) {
  const seen = { login: 0 };
  const server = net.createServer((plain) => {
    let sock: net.Socket = plain;
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("latin1");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const [tag, cmdRaw] = line.split(" ");
        const cmd = (cmdRaw ?? "").toUpperCase();
        if (cmd === "CAPABILITY") {
          sock.write((sock === plain ? "* CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED" : "* CAPABILITY IMAP4rev1") + "\r\n" + tag + " OK done\r\n");
        } else if (cmd === "STARTTLS" && sock === plain) {
          plain.off("data", onData);
          plain.write(tag + " OK Begin TLS\r\n");
          const secure = new tls.TLSSocket(plain, { isServer: true, key: kc.key, cert: kc.cert });
          secure.on("error", () => undefined);
          secure.on("data", onData);
          sock = secure;
        } else if (cmd === "LOGIN" || cmd === "AUTHENTICATE") {
          seen.login++;
          sock.write(tag + " OK [CAPABILITY IMAP4rev1] Logged in\r\n");
        } else if (cmd === "LOGOUT") {
          sock.write("* BYE\r\n" + tag + " OK bye\r\n");
          sock.end();
        } else if (tag) {
          sock.write(tag + " OK done\r\n");
        }
      }
    };
    plain.on("error", () => undefined);
    plain.on("data", onData);
    plain.write("* OK [CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED] Bridge ready\r\n");
  });
  return { server, seen };
}

/** A tiny SMTP server: EHLO, STARTTLS, then AUTH. Records whether a sign-in ever arrived. */
function fakeSmtp(kc: KeyCert) {
  const seen = { auth: 0 };
  const server = net.createServer((plain) => {
    let sock: net.Socket = plain;
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("latin1");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const cmd = line.split(" ")[0]!.toUpperCase();
        if (cmd === "EHLO") {
          sock.write(sock === plain ? "250-bridge\r\n250 STARTTLS\r\n" : "250-bridge\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (cmd === "STARTTLS" && sock === plain) {
          plain.off("data", onData);
          plain.write("220 Go ahead\r\n");
          const secure = new tls.TLSSocket(plain, { isServer: true, key: kc.key, cert: kc.cert });
          secure.on("error", () => undefined);
          secure.on("data", onData);
          sock = secure;
        } else if (cmd === "AUTH") {
          seen.auth++;
          sock.write("235 ok\r\n");
        } else if (cmd === "QUIT") {
          sock.write("221 bye\r\n");
          sock.end();
        } else if (line) {
          sock.write("250 ok\r\n");
        }
      }
    };
    plain.on("error", () => undefined);
    plain.on("data", onData);
    plain.write("220 bridge ESMTP\r\n");
  });
  return { server, seen };
}

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as net.AddressInfo).port;
}

const fullPin = (imap: PinnedCert, smtp: PinnedCert): BridgePin => ({ imap, smtp, pinnedAt: "2026-12-15T23:00:00.000Z", pinnedBy: "u1" });
const cfg = { imapHost: ["192", "168", "15", "43"].join("."), imapPort: 1143, imapSecurity: "starttls", smtpHost: ["192", "168", "15", "43"].join("."), smtpPort: 1025, smtpSecurity: "starttls", provider: "proton" };

before(() => {
  dir = mkdtempSync(join(tmpdir(), "crok-pin-"));
  bridgeA = makeCert("a");
  bridgeB = makeCert("b");
});
after(() => rmSync(dir, { recursive: true, force: true }));

describe("fingerprints", () => {
  it("normalizes the forms people copy", () => {
    const fp = bridgeA.pin.sha256;
    assert.match(fp, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    assert.equal(normalizeFingerprint(fp.toLowerCase().replaceAll(":", "")), fp);
    assert.equal(normalizeFingerprint("SHA256 Fingerprint=" + fp), fp);
    assert.equal(normalizeFingerprint("nope"), "");
    assert.ok(fingerprintsMatch(fp, fp.toLowerCase()));
    assert.ok(!fingerprintsMatch(fp, bridgeB.pin.sha256));
    assert.ok(!fingerprintsMatch("", ""));
  });

  it("a DER certificate pins to the same fingerprint as its PEM", () => {
    const der = Buffer.from(bridgeA.cert.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64");
    assert.deepEqual(pinFromDer(der).sha256, bridgeA.pin.sha256);
  });

  it("checks a presented certificate against the pin", () => {
    assert.equal(checkPinnedCertificate(bridgeA.pin, { fingerprint256: bridgeA.pin.sha256 }), undefined);
    const err = checkPinnedCertificate(bridgeA.pin, { fingerprint256: bridgeB.pin.sha256 });
    assert.equal(err?.message, PIN_MISMATCH);
    assert.ok(isPinFailure(err));
    assert.ok(isPinFailure({ code: "DEPTH_ZERO_SELF_SIGNED_CERT", message: "self-signed certificate" }));
    assert.ok(!isPinFailure(new Error("connect ECONNREFUSED 127.0.0.1:1143")));
  });

  it("a stored pin must be well formed", () => {
    assert.ok(validBridgePin(fullPin(bridgeA.pin, bridgeA.pin)));
    assert.ok(!validBridgePin({ imap: bridgeA.pin }));
    assert.ok(!validBridgePin(fullPin({ sha256: "AA", pem: bridgeA.cert }, bridgeA.pin)));
    assert.ok(!validBridgePin(fullPin({ sha256: bridgeA.pin.sha256, pem: "not a cert" }, bridgeA.pin)));
  });

  it("pinned TLS options trust only the pinned certificate", () => {
    const o = tlsOptions(true, bridgeA.pin) as { rejectUnauthorized: boolean; ca: string[] };
    assert.equal(o.rejectUnauthorized, true, "a pin overrides allowSelfSigned");
    assert.deepEqual(o.ca, [bridgeA.cert]);
    assert.equal(tlsOptions(true).rejectUnauthorized, false);
  });
});

describe("pin on save (trust on first use)", () => {
  it("first save pins", () => {
    assert.deepEqual(planPinOnSave(null, cfg), { kind: "first" });
  });
  it("an unpinned company (saved before pinning) pins on its next save", () => {
    assert.deepEqual(planPinOnSave({ ...cfg }, cfg), { kind: "first" });
  });
  it("same Bridge address keeps the pin", () => {
    const pin = fullPin(bridgeA.pin, bridgeA.pin);
    assert.deepEqual(planPinOnSave({ ...cfg, tlsPin: pin }, cfg), { kind: "keep", pin });
  });
  it("a new Bridge address clears the pin until a step-up re-pin", () => {
    const pin = fullPin(bridgeA.pin, bridgeA.pin);
    assert.deepEqual(planPinOnSave({ ...cfg, tlsPin: pin }, { ...cfg, imapHost: ["192", "168", "15", "99"].join(".") }), { kind: "repin-needed" });
    assert.deepEqual(planPinOnSave({ ...cfg, tlsPin: pin }, { ...cfg, smtpPort: 1026 }), { kind: "repin-needed" });
    // Saving again does not quietly pin a new certificate.
    assert.deepEqual(planPinOnSave({ ...cfg, imapHost: ["192", "168", "15", "99"].join("."), tlsRepin: true }, { ...cfg, imapHost: ["192", "168", "15", "99"].join(".") }), { kind: "repin-needed" });
  });
  it("no usable pin means no connection, with a clear reason", () => {
    assert.equal(pinProblem({}), PIN_MISSING);
    assert.equal(pinProblem({ tlsRepin: true }), PIN_REPIN_NEEDED);
    assert.equal(pinProblem({ tlsPin: fullPin(bridgeA.pin, bridgeA.pin) }), null);
  });
});

describe("pin storage with the company mail settings", () => {
  it("first save pins, same address keeps it, a new address needs Re-pin, Re-pin stores it", async () => {
    const pg = new PGlite();
    const q: Query = async <T,>(text: string, params: unknown[]) => (await pg.query(text, params)).rows as T[];
    await applyMailTables((sql) => pg.exec(sql));
    const KEY = randomBytes(32).toString("base64");
    const sealer: Sealer = { seal: (p, c) => sealSecret(p, KEY, c), open: (s, c) => openSecret(s, KEY, c) };
    const admin = { shopId: "shop-1", userId: "u1", isAdmin: true };
    let reads = 0;
    const deps = {
      sealer,
      hostedBase: "crok.us.com",
      newToken: () => "t",
      pinBridge: async (_c: ImapConfig, userId: string) => (reads++, { ...fullPin(bridgeA.pin, bridgeA.pin), pinnedBy: userId }),
    };
    const input = (host: string) => ({ mode: "imap" as const, config: { ...cfg, imapHost: host, smtpHost: host, tlsPin: "forged" } });
    const pinOf = async () => {
      const s = await loadSettings(q, "shop-1", "crok.us.com");
      return s.mode === "imap" ? s.config : null;
    };
    try {
      await saveSettings(q, admin, input(["192", "168", "15", "43"].join(".")), deps);
      assert.equal(reads, 1);
      assert.equal((await pinOf())?.tlsPin?.imap.sha256, bridgeA.pin.sha256, "the browser cannot supply a pin");
      await saveSettings(q, admin, input(["192", "168", "15", "43"].join(".")), deps);
      assert.equal(reads, 1, "same address keeps the pin without reading again");
      await saveSettings(q, admin, input(["192", "168", "15", "44"].join(".")), deps);
      let c = await pinOf();
      assert.equal(c?.tlsPin, undefined);
      assert.equal(c?.tlsRepin, true);
      await saveSettings(q, admin, input(["192", "168", "15", "44"].join(".")), deps);
      assert.equal(reads, 1, "saving again does not quietly pin");
      await assert.rejects(saveBridgePin(q, { ...admin, isAdmin: false }, fullPin(bridgeB.pin, bridgeB.pin)));
      await saveBridgePin(q, admin, fullPin(bridgeB.pin, bridgeB.pin));
      c = await pinOf();
      assert.equal(c?.tlsPin?.smtp.sha256, bridgeB.pin.sha256);
      assert.equal(c?.tlsRepin, undefined);
    } finally {
      await pg.close();
    }
  });
});

describe("pinned IMAP and SMTP connections", () => {
  it("first pin: reads the certificate Bridge presents on IMAP STARTTLS without signing in", async () => {
    const { server, seen } = fakeImap(bridgeA);
    const port = await listen(server);
    try {
      const got = await fetchServerCertificate({ host: "127.0.0.1", port, security: "starttls" }, "imap", 5000);
      assert.equal(got.sha256, bridgeA.pin.sha256);
      assert.equal(seen.login, 0);
    } finally {
      server.close();
    }
  });

  it("first pin: reads the certificate Bridge presents on SMTP STARTTLS without signing in", async () => {
    const { server, seen } = fakeSmtp(bridgeB);
    const port = await listen(server);
    try {
      const got = await fetchServerCertificate({ host: "127.0.0.1", port, security: "starttls" }, "smtp", 5000);
      assert.equal(got.sha256, bridgeB.pin.sha256);
      assert.equal(seen.auth, 0);
    } finally {
      server.close();
    }
  });

  it("IMAP match: the pinned Bridge gets the sign-in", async () => {
    const { server, seen } = fakeImap(bridgeA);
    const port = await listen(server);
    try {
      const a = new ImapAdapter({
        imap: { host: "127.0.0.1", port, security: "starttls" },
        smtp: { host: "127.0.0.1", port, security: "starttls" },
        auth: { user: "u", pass: "p" },
        pin: { imap: bridgeA.pin, smtp: bridgeA.pin },
        timeoutMs: 5000,
      });
      await a.verify();
      assert.equal(seen.login, 1);
    } finally {
      server.close();
    }
  });

  it("IMAP mismatch: refused before LOGIN, with the clear message", async () => {
    const { server, seen } = fakeImap(bridgeB);
    const port = await listen(server);
    try {
      const a = new ImapAdapter({
        imap: { host: "127.0.0.1", port, security: "starttls" },
        smtp: { host: "127.0.0.1", port, security: "starttls" },
        auth: { user: "u", pass: "p" },
        allowSelfSigned: true,
        pin: { imap: bridgeA.pin, smtp: bridgeA.pin },
        timeoutMs: 5000,
      });
      await assert.rejects(a.verify(), (e: Error) => e.message === PIN_MISMATCH);
      assert.equal(seen.login, 0, "no password was sent");
    } finally {
      server.close();
    }
  });

  it("SMTP match and mismatch: AUTH only reaches the pinned Bridge", async () => {
    const { server, seen } = fakeSmtp(bridgeA);
    const port = await listen(server);
    const transport = (pin: PinnedCert) =>
      nodemailer.createTransport({ host: "127.0.0.1", port, secure: false, requireTLS: true, auth: { user: "u", pass: "p" }, tls: tlsOptions(true, pin), connectionTimeout: 5000 });
    try {
      await assert.rejects(transport(bridgeB.pin).verify());
      assert.equal(seen.auth, 0, "no password was sent to the wrong certificate");
      await transport(bridgeA.pin).verify();
      assert.equal(seen.auth, 1);
    } finally {
      server.close();
    }
  });
});
