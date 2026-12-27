/**
 * Database steps for `crok admin create-owner` and `crok admin adopt-sample`.
 * No CLI and no process.exit, so a test can call these inside a transaction.
 */
import { randomUUID } from "node:crypto";
import { hashToken, newToken, OWNER_RECOVERY_TTL_MIN, sampleOwnerOnly, validEmail } from "./crok-admin-core.mjs";
import { adoptSampleOwner, SAMPLE_SHOP_ID } from "./sample-adopt.mjs";
import { sampleSeedRefusal } from "./sample-seed-gate.mjs";

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {{ email: string, name?: string }} input
 * @param {Record<string, string | undefined>} [env]
 */
export async function createOwnerRecord(q, input, env = process.env) {
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!validEmail(email)) {
    const err = new Error("Pass --email with the owner's email address.");
    err.code = "OWNER_EMAIL";
    throw err;
  }
  const existing = await q(`select email, source from shop_owner`);
  if (existing.length && !sampleOwnerOnly(existing)) {
    const err = new Error(`An owner is already set (${existing.map((r) => r.email).join(", ")}). Use: crok admin reset-owner`);
    err.code = "OWNER_EXISTS";
    throw err;
  }
  if (sampleOwnerOnly(existing)) {
    await q(`delete from shop_owner where source = 'sample' or email like '%@sample.invalid'`);
  }
  const claimed = await q(
    `insert into shop_owner (email, source) select $1, 'cli' where not exists (select 1 from shop_owner) returning email`,
    [email],
  );
  if (!claimed.length) throw new Error("Another owner was set at the same time. Nothing changed.");
  let user = (await q(`select id, name from "user" where lower(email) = $1 limit 1`, [email]))[0];
  const name = String(input.name || user?.name || email.split("@")[0]).slice(0, 120);
  if (!user) {
    const id = randomUUID();
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, false, now(), now())`,
      [id, name, email],
    );
    user = { id, name };
  }
  let adopted = false;
  if (!sampleSeedRefusal(env)) {
    const seat = await q(`select 1 as ok from employees where shop_id = $1 and role = 'owner' limit 1`, [SAMPLE_SHOP_ID]);
    if (seat.length) {
      const result = await adoptSampleOwner(q, { userId: String(user.id), email, name }, env);
      adopted = Boolean(result.adopted);
    }
  }
  await q(`update auth_token set used_at = now() where user_id = $1 and purpose = 'owner_recovery' and used_at is null`, [user.id]);
  const token = newToken();
  await q(
    `insert into auth_token (token_hash, purpose, user_id, email, expires_at) values ($1,'owner_recovery',$2,$3, now() + ($4 || ' minutes')::interval)`,
    [hashToken(token), user.id, email, String(OWNER_RECOVERY_TTL_MIN)],
  );
  return { userId: String(user.id), email, name, token, adopted };
}

/**
 * Seat an already-stored real owner on the sample shop. No password link and no authenticator change.
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {{ email: string }} input
 * @param {Record<string, string | undefined>} [env]
 */
export async function adoptSampleRecord(q, input, env = process.env) {
  const refused = sampleSeedRefusal(env);
  if (refused) {
    const err = new Error(refused);
    err.code = "SAMPLE_SEED_REFUSED";
    throw err;
  }
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!validEmail(email)) {
    const err = new Error("Pass --email with the owner's email address.");
    err.code = "OWNER_EMAIL";
    throw err;
  }
  const owners = await q(`select email, source from shop_owner where lower(email) = $1`, [email]);
  const source = String(owners[0]?.source ?? "");
  if (!owners[0] || source === "sample" || email.endsWith("@sample.invalid")) {
    throw new Error(`${email} is not a real CROK owner.`);
  }
  const user = (await q(`select id, name from "user" where lower(email) = $1 limit 1`, [email]))[0];
  if (!user) throw new Error(`No CROK account exists for ${email} yet.`);
  const seat = await q(`select 1 as ok from employees where shop_id = $1 and role = 'owner' limit 1`, [SAMPLE_SHOP_ID]);
  if (!seat.length) throw new Error("No sample shop to adopt. Load one with: sudo crok seed-sample");
  const result = await adoptSampleOwner(q, { userId: String(user.id), email, name: String(user.name || email) }, env);
  return { ...result, userId: String(user.id), email };
}
