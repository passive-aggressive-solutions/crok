/**
 * Owner or developer recovery. Resetting passkeys is audited and needs the default step-up.
 * The auth secret is not read or changed. The admin role name cannot do this.
 * Passkey-only sign-in is an owner-only switch, also behind step-up. It never touches a passkey row.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { commitMajorStep } from "./mfa-methods-core.ts";
import { inShopTransaction } from "../shop-tx.ts";
import { canManagePasskeys, canSetPasskeyOnly, PASSKEY_ONLY_OWNER, PASSKEY_RESET_AUDIT } from "./passkey-policy-core.ts";

export const setShopPasskeysRequired = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ required: z.boolean(), grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const [shopId, me] = await Promise.all([shopIdFor(context.userId), shopAccessFor(context.userId)]);
    if (!canManagePasskeys(me)) throw new Error("Only an owner or developer can require passkeys.");
    const { value, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "passkey.reset", data.grantId, process.env, shopId, async () => {
        await q(
          `insert into shop_auth_policy (shop_id, require_passkeys) values ($1, $2)
           on conflict (shop_id) do update set require_passkeys = excluded.require_passkeys`,
          [shopId, data.required],
        );
        return { ok: true as const, required: data.required };
      }),
    );
    await noteChange(context.userId, "security", `{who} ${data.required ? "required" : "cleared"} shop passkeys.`);
    return { ...value, proof };
  });

export const resetUserPasskeys = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ userId: z.string().min(1).max(80), grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const [shopId, me] = await Promise.all([shopIdFor(context.userId), shopAccessFor(context.userId)]);
    if (!canManagePasskeys(me)) throw new Error("Only an owner or developer can reset passkeys.");
    const { proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "passkey.reset", data.grantId, process.env, data.userId, async () => {
        const inShop = await q<{ id: string }>(
          `select e.user_id as id from employees e where e.shop_id = $1 and e.user_id = $2 limit 1`,
          [shopId, data.userId],
        );
        if (!inShop[0]) throw new Error("That person is not in this shop.");
        await q(`delete from shop_mfa_passkey where user_id = $1`, [data.userId]);
        await q(`delete from shop_mfa_method where user_id = $1 and method = 'passkey'`, [data.userId]);
        return { ok: true as const };
      }),
    );
    await noteChange(context.userId, "security", `{who} ${PASSKEY_RESET_AUDIT}.`);
    return { ok: true as const, proof };
  });

/** Company sign-in switches as this person sees them. Flags only. */
export const getShopSignInPolicy = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const [shopId, me] = await Promise.all([shopIdFor(context.userId), shopAccessFor(context.userId)]);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    let passkeyOnly = false;
    let requirePasskeys = false;
    try {
      const row = (await sql.query<{ passkey_only: boolean; require_passkeys: boolean }>(
        `select passkey_only, require_passkeys from shop_auth_policy where shop_id = $1`,
        [shopId],
      ))[0];
      passkeyOnly = Boolean(row?.passkey_only);
      requirePasskeys = Boolean(row?.require_passkeys);
    } catch {
      // Before 0282 the column is missing. The switch reads as off.
    }
    return { passkeyOnly, requirePasskeys, canChange: canSetPasskeyOnly(me), shopId };
  });

/**
 * Owner only, after step-up. On: people in this company who have a passkey sign in with it alone,
 * and their password is refused. People with no passkey keep the password. Off: password first again.
 */
export const setShopPasskeyOnly = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ passkeyOnly: z.boolean(), grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const [shopId, me] = await Promise.all([shopIdFor(context.userId), shopAccessFor(context.userId)]);
    if (!canSetPasskeyOnly(me)) throw new Error(PASSKEY_ONLY_OWNER);
    if (data.passkeyOnly) {
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      const mine = await sql.query<{ n: number }>(`select count(*)::int as n from shop_mfa_passkey where user_id = $1`, [context.userId]);
      if (!(Number(mine[0]?.n) > 0)) throw new Error("Add a passkey to your own account before turning on passkey-only sign-in.");
    }
    const { value, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "passkey.only", data.grantId, process.env, shopId, async () => {
        await q(
          `insert into shop_auth_policy (shop_id, passkey_only) values ($1, $2)
           on conflict (shop_id) do update set passkey_only = excluded.passkey_only`,
          [shopId, data.passkeyOnly],
        );
        return { ok: true as const, passkeyOnly: data.passkeyOnly };
      }),
    );
    await noteChange(context.userId, "security", `{who} turned passkey-only sign-in ${data.passkeyOnly ? "on" : "off"}.`);
    return { ...value, proof };
  });
