import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMail, transportOptions, validFrom, validHost } from "./system-mail-core.ts";

const stored = { host: "smtp.example.com", port: 587, username: "u", password: "p", fromAddress: "Co <a@example.com>", enabled: true };

test("demo channel keeps DEMO_* behaviour", () => {
  assert.equal(resolveMail("demo", {}).mode, "console");
  const r = resolveMail("demo", { DEMO_MAIL_TRANSPORT: "smtp", DEMO_SMTP_USER: "x", DEMO_SMTP_PASS: "y" });
  assert.equal(r.mode, "smtp");
  if (r.mode === "smtp") { assert.equal(r.smtp.host, "smtp-relay.brevo.com"); assert.equal(r.smtp.from, "CROK Demo <demo@crok.us.com>"); }
});

test("careers stays off without CAREERS_* and never uses the system sender", () => {
  assert.equal(resolveMail("careers", { SYSTEM_SMTP_HOST: "h.example.com", SYSTEM_MAIL_FROM: "a@b.co" }, stored).mode, "off");
  assert.equal(resolveMail("careers", { CAREERS_MAIL_TRANSPORT: "smtp", CAREERS_SMTP_USER: "u" }).mode, "off");
  assert.equal(resolveMail("careers", { CAREERS_MAIL_TRANSPORT: "console", NODE_ENV: "production" }).mode, "off");
  assert.equal(resolveMail("careers", { CAREERS_MAIL_TRANSPORT: "console", CROK_INSTALL: "1" }).mode, "off");
  assert.equal(resolveMail("careers", { CAREERS_MAIL_TRANSPORT: "console" }).mode, "console");
  assert.equal(resolveMail("careers", { CAREERS_MAIL_TRANSPORT: "smtp", CAREERS_SMTP_USER: "u", CAREERS_SMTP_PASS: "p" }).mode, "smtp");
});

test("system channel: db, then env, then off", () => {
  const db = resolveMail("system", { SYSTEM_SMTP_HOST: "e.example.com", SYSTEM_MAIL_FROM: "e@x.co" }, stored);
  assert.equal(db.mode === "smtp" && db.source, "db");
  const env = resolveMail("system", { SYSTEM_SMTP_HOST: "e.example.com", SYSTEM_MAIL_FROM: "e@x.co" }, { ...stored, enabled: false });
  assert.equal(env.mode === "smtp" && env.source, "env");
  assert.equal(resolveMail("system", {}).mode, "off");
  assert.equal(resolveMail("system", { SYSTEM_MAIL_TRANSPORT: "console", NODE_ENV: "production" }).mode, "off");
  assert.equal(resolveMail("system", { SYSTEM_MAIL_TRANSPORT: "console" }).mode, "console");
});

test("TLS: 465 implicit, otherwise STARTTLS required", () => {
  assert.deepEqual([transportOptions({ host: "h", port: 465, from: "a" }).secure, transportOptions({ host: "h", port: 587, from: "a" }).requireTLS], [true, true]);
});

test("validation", () => {
  assert.ok(validFrom("Co <a@example.com>"));
  assert.ok(!validFrom("a@example.com\r\nBcc: x@y.z"));
  assert.ok(validHost("smtp-relay.brevo.com"));
  assert.ok(!validHost("smtp relay"));
});
