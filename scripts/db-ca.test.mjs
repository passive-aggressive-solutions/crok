import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyDbCa, caFileFor, databaseUrlForClient, pgClientOptions, POSTGRES_CA, sslForDatabaseUrl } from "./db-ca.mjs";

const url = "postgresql://crok:pw@" + ["192", "168", "15", "33"].join(".") + ":5432/crok?sslmode=verify-full";

test("sslrootcert in the URL is left alone", () => {
  const given = `${url}&sslrootcert=${encodeURIComponent("/etc/crok/postgres-ca.crt")}`;
  assert.equal(applyDbCa(given, "/somewhere/else.crt"), given);
});

test("CROK_DB_CA is appended when the URL has no sslrootcert", () => {
  const out = databaseUrlForClient({ DATABASE_URL: url, CROK_DB_CA: "/etc/crok/postgres-ca.crt" }, () => false);
  assert.equal(out, `${url}&sslrootcert=${encodeURIComponent("/etc/crok/postgres-ca.crt")}`);
});

test("the default CA file is used when CROK_DB_CA is unset and the file exists", () => {
  assert.equal(caFileFor({}, (p) => p === POSTGRES_CA), POSTGRES_CA);
  assert.equal(caFileFor({}, () => false), "");
  assert.equal(databaseUrlForClient({ DATABASE_URL: url }, () => false), url);
});

test("verify-full against an IP checks that IP, not localhost", () => {
  const ssl = sslForDatabaseUrl(url);
  assert.equal(ssl.servername, ["192", "168", "15", "33"].join("."));
  assert.equal(ssl.rejectUnauthorized, true);
  assert.equal(ssl.checkServerIdentity("localhost", { subjectaltname: "IP Address:" + ["192", "168", "15", "33"].join(".") }), undefined);
  const wrong = ssl.checkServerIdentity("localhost", { subjectaltname: "DNS:localhost" });
  assert.ok(wrong);
  assert.match(String(wrong.message), new RegExp(["192", "168", "15", "33"].join("\.")));
});

test("a hostname SAN verifies when the URL host is that name", () => {
  const ssl = sslForDatabaseUrl("postgresql://crok:pw@db.internal:5432/crok?sslmode=verify-full");
  assert.equal(ssl.servername, "db.internal");
  assert.equal(ssl.checkServerIdentity("localhost", { subjectaltname: "DNS:db.internal" }), undefined);
  assert.ok(ssl.checkServerIdentity("db.internal", { subjectaltname: "DNS:localhost" }));
});

test("require and verify-ca keep rejectUnauthorized on and set servername", () => {
  for (const mode of ["require", "verify-ca"]) {
    const ssl = sslForDatabaseUrl(`postgresql://crok:pw@10.1.1.8:5432/crok?sslmode=${mode}`);
    assert.equal(ssl.rejectUnauthorized, true);
    assert.equal(ssl.servername, "10.1.1.8");
  }
});

test("a loopback URL without sslmode does not replace the driver defaults", () => {
  const opts = pgClientOptions("postgresql://crok:pw@127.0.0.1:5432/crok", { max: 1 });
  assert.equal(opts.ssl, undefined);
  assert.equal(opts.max, 1);
  assert.equal(opts.connectionString, "postgresql://crok:pw@127.0.0.1:5432/crok");
});

test("the CA file is loaded and a missing file is an error", () => {
  const withCa = `${url}&sslrootcert=${encodeURIComponent("/etc/crok/postgres-ca.crt")}`;
  const ssl = sslForDatabaseUrl(withCa, () => "CERT");
  assert.equal(ssl.ca, "CERT");
  assert.equal(ssl.rejectUnauthorized, true);
  assert.throws(() => sslForDatabaseUrl(withCa, () => { throw new Error("enoent"); }), /Can't read the database CA file/);
});

test("verification is never turned off", () => {
  const src = readFileSync(new URL("./db-ca.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /rejectUnauthorized:\s*false/);
});
