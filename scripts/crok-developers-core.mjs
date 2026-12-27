/**
 * crok developers seed. Real addresses stay on the server. This file does not
 * list any. The person must already have a sign-in account.
 */
import { hashEmail } from "../src/lib/auth/reset-core.ts";

export const DEVELOPER_FLAG = "developer";
export const DEVELOPER_FLAG_EVENT = "developer_flag";

export { hashEmail };

/** @param {string} email */
export function validEmail(email) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(email ?? "").trim());
}

/**
 * @param {string[]} argv process.argv.slice(2), including the leading "developers"
 * @returns {{ email: string }}
 */
export function parseDeveloperArgs(argv) {
  const args = [...argv];
  if (args[0] === "developers") args.shift();
  if (args[0] !== "seed") throw new Error("Usage: crok developers seed --email ADDR");
  args.shift();
  let email = "";
  while (args.length) {
    const flag = args.shift();
    if (flag === "--email") {
      email = String(args.shift() ?? "").trim().toLowerCase();
      continue;
    }
    throw new Error(`Unknown option ${flag}. Usage: crok developers seed --email ADDR`);
  }
  if (!validEmail(email)) throw new Error("Usage: crok developers seed --email ADDR");
  return { email };
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} email
 * @param {string} actor
 * @returns {Promise<"seeded" | "already" | "missing">}
 */
export async function seedDeveloperEmail(q, email, actor) {
  const normalized = String(email ?? "").trim().toLowerCase();
  if (!validEmail(normalized)) throw new Error("Usage: crok developers seed --email ADDR");
  const users = await q(`select id from "user" where lower(email) = $1`, [normalized]);
  const id = String(users[0]?.id ?? "");
  if (!id) return "missing";
  const existing = await q(`select enabled from user_flags where user_id = $1 and flag = $2`, [id, DEVELOPER_FLAG]);
  const enabled = existing[0]?.enabled;
  if (enabled === true || enabled === "t" || enabled === "true") return "already";
  const who = String(actor ?? "cli").slice(0, 200);
  await q(
    `insert into user_flags (user_id, flag, enabled, granted_by, granted_at, revoked_by, revoked_at, note)
     values ($1, $2, true, $3, now(), null, null, 'cli seed')
     on conflict (user_id, flag) do update set
       enabled = true,
       granted_by = excluded.granted_by,
       granted_at = now(),
       revoked_by = null,
       revoked_at = null,
       note = excluded.note`,
    [id, DEVELOPER_FLAG, who],
  );
  await q(
    `insert into auth_event_log (event, user_id, email_hash, ip, detail) values ($1, $2, $3, 'cli', 'seed')`,
    [DEVELOPER_FLAG_EVENT, id, hashEmail(normalized)],
  );
  return "seeded";
}
