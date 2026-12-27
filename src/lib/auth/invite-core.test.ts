import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { consumeInvite, grantEnroll, issueInvite, mayEnrollMfa, peekInvite, type Q } from "./invite-core.ts";
import { hashToken } from "./reset-core.ts";

let q: Q;
before(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "..", "migrations", "0069_employee_invite.sql"), "utf8"));
  await db.exec(`create table account (id text primary key, "userId" text, "providerId" text)`);
  q = (async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows) as Q;
});
const base = { shopId: "doug", employeeId: 7, issuedBy: "doug" };

describe("employee invites (C1)", () => {
  it("stores only the hash and is bound to its email", async () => {
    const t = await issueInvite(q, { ...base, email: "Sue@Shop.com " });
    const raw = await q<{ token_hash: string; email: string }>(`select token_hash, email from employee_invite`);
    assert.ok(raw.every((r) => r.token_hash !== t));
    assert.ok(raw.some((r) => r.token_hash === hashToken(t) && r.email === "sue@shop.com"));
    assert.equal((await peekInvite(q, t))?.email, "sue@shop.com");
    assert.equal(await consumeInvite(q, t, "mallory@shop.com"), null, "another email can't use it");
    assert.ok(await peekInvite(q, t), "a wrong-email try doesn't burn the link");
    assert.equal((await consumeInvite(q, t, " SUE@shop.com"))?.email, "sue@shop.com");
  });
  it("works once", async () => {
    const t = await issueInvite(q, { ...base, email: "ann@shop.com" });
    assert.ok(await consumeInvite(q, t, "ann@shop.com"));
    assert.equal(await consumeInvite(q, t, "ann@shop.com"), null);
    assert.equal(await peekInvite(q, t), null);
  });
  it("expires", async () => {
    const t = await issueInvite(q, { ...base, email: "old@shop.com" });
    await q(`update employee_invite set expires_at = now() - interval '1 second' where token_hash = $1`, [hashToken(t)]);
    assert.equal(await peekInvite(q, t), null);
    assert.equal(await consumeInvite(q, t, "old@shop.com"), null);
    const fresh = await issueInvite(q, { ...base, email: "ttl@shop.com" });
    const r = await q<{ h: number }>(`select extract(epoch from expires_at - created_at)/3600 as h from employee_invite where token_hash = $1`, [hashToken(fresh)]);
    assert.ok(Math.abs(Number(r[0]!.h) - 72) < 0.01, "72-hour lifetime");
  });
  it("re-issuing revokes the earlier link", async () => {
    const a = await issueInvite(q, { ...base, email: "bo@shop.com" });
    const b = await issueInvite(q, { ...base, email: "BO@shop.com" });
    assert.equal(await consumeInvite(q, a, "bo@shop.com"), null);
    assert.ok(await consumeInvite(q, b, "bo@shop.com"));
  });
  it("rejects junk tokens", async () => {
    assert.equal(await peekInvite(q, "nope"), null);
    assert.equal(await consumeInvite(q, "x".repeat(43) + "'", "a@b.co"), null);
  });
  it("only invited, owner-recovery or Google/X accounts may start MFA", async () => {
    await q(`insert into account values ('a1','self','credential'), ('a2','goog','google'), ('a3','inv','credential')`);
    assert.equal(await mayEnrollMfa(q, "self"), false);
    assert.equal(await mayEnrollMfa(q, "goog"), true);
    assert.equal(await mayEnrollMfa(q, "inv"), false);
    await grantEnroll(q, "inv", "invite");
    assert.equal(await mayEnrollMfa(q, "inv"), true);
  });
});
