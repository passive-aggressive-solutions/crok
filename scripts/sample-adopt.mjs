import { sampleSeedRefusal } from "./sample-seed-gate.mjs";

/**
 * Seat a real owner on the sample shop.
 *
 * Sample rows live under the shop id "sample-owner" (projects.user_id, employees.shop_id,
 * and the other module tables). crok admin create-owner used to insert a new user id and
 * replace the shop_owner row without an employees seat, so shopIdFor fell through to that
 * new id and every module list was empty. Adoption points the sample shop's owner seat at
 * the real account. It does not copy rows onto another shop, and it does not change a
 * password or an authenticator.
 */
export const SAMPLE_SHOP_ID = "sample-owner";
export const SAMPLE_OWNER_USER_ID = "sample-owner";

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {{ userId: string, email: string, name?: string }} owner
 * @param {Record<string, string | undefined>} [env]
 */
export async function adoptSampleOwner(q, owner, env = process.env) {
  const refused = sampleSeedRefusal(env);
  if (refused) {
    const err = new Error(refused);
    err.code = "SAMPLE_SEED_REFUSED";
    throw err;
  }
  const email = String(owner.email ?? "").trim().toLowerCase();
  const userId = String(owner.userId ?? "").trim();
  const name = String(owner.name || email.split("@")[0] || "Owner").slice(0, 120);
  if (!userId || !email.includes("@")) throw new Error("The real owner account is missing.");
  const seat = await q(
    `select id, user_id, email from employees
      where shop_id = $1 and role = 'owner'
      order by id
      limit 1`,
    [SAMPLE_SHOP_ID],
  );
  if (!seat[0]) {
    throw new Error("No sample shop to adopt. Load one with: sudo crok seed-sample");
  }
  const previousUserId = String(seat[0].user_id ?? "");
  if (previousUserId === userId && String(seat[0].email ?? "").toLowerCase() === email) {
    return { already: true, adopted: false, shopId: SAMPLE_SHOP_ID };
  }
  await q(`update employees set user_id = $1, email = $2, name = $3 where id = $4`, [
    userId,
    email,
    name,
    seat[0].id,
  ]);
  if (previousUserId && previousUserId !== userId) {
    await q(
      `insert into chat_members (conversation_id, user_id)
       select m.conversation_id, $1
         from chat_members m
         join chat_conversations c on c.id = m.conversation_id
        where c.shop_id = $2 and m.user_id = $3
          and not exists (
            select 1 from chat_members x
             where x.conversation_id = m.conversation_id and x.user_id = $1
          )`,
      [userId, SAMPLE_SHOP_ID, previousUserId],
    );
    await q(
      `update chat_messages set user_id = $1
        where user_id = $2
          and conversation_id in (select id from chat_conversations where shop_id = $3)`,
      [userId, previousUserId, SAMPLE_SHOP_ID],
    );
    await q(
      `delete from chat_members m
         using chat_conversations c
        where m.conversation_id = c.id
          and c.shop_id = $1
          and m.user_id = $2
          and m.user_id <> $3`,
      [SAMPLE_SHOP_ID, previousUserId, userId],
    );
    await retirePlaceholderLogin(q, previousUserId);
  }
  return { already: false, adopted: true, shopId: SAMPLE_SHOP_ID };
}

/**
 * The placeholder login's id is the shop id. Leaving it able to sign in would
 * resolve shopIdFor back to the shop and pick the owner seat. Rename it only
 * when it has no password and no authenticator.
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {string} userId
 */
async function retirePlaceholderLogin(q, userId) {
  if (userId !== SAMPLE_OWNER_USER_ID) return;
  const row = await q(`select email from "user" where id = $1`, [userId]);
  const email = String(row[0]?.email ?? "").toLowerCase();
  if (!email.endsWith("@sample.invalid")) return;
  const password = await q(
    `select 1 from account where "userId" = $1 and coalesce(password, '') <> ''`,
    [userId],
  ).catch(() => [{ locked: true }]);
  if (password.length) {
    throw new Error("The sample owner login has a password. It was left in place. Remove that login before adopting.");
  }
  const mfa = await q(`select 1 from shop_mfa where user_id = $1`, [userId]).catch(() => []);
  if (mfa.length) {
    throw new Error("The sample owner login has an authenticator. It was left in place.");
  }
  await q(`update "user" set id = $1, email = $2, name = $3, "updatedAt" = now() where id = $4`, [
    "sample-owner-retired",
    "retired-owner@sample.invalid",
    "Retired sample owner",
    userId,
  ]);
}
