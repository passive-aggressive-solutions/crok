/**
 * LAN-only mode: owner switch with the default step-up. See lan-only-core.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { commitMajorStep } from "./auth/mfa-methods-core.ts";
import { inShopTransaction } from "./shop-tx.ts";
import {
  DEFAULT_LAN_CIDRS,
  LAN_ONLY_OWNER,
  canSetLanOnly,
  ipInLanCidrs,
  lanOnlyForcedOff,
  parseLanCidrList,
  savingLocksOut,
  validateLanCidrs,
} from "./lan-only-core.ts";

/** Step-up scope. The setting is install-wide, not per company. */
export const LAN_ONLY_SCOPE = "install";

async function seatFor(userId: string) {
  const [me, { getSql }, { isOwnerEmail }] = await Promise.all([shopAccessFor(userId), import("@/lib/db"), import("@/lib/shop")]);
  const sql = await getSql();
  const who = await sql.query<{ email: string }>('select coalesce(email, \'\') as email from "user" where id = $1', [userId]);
  return { ...me, softwareOwner: isOwnerEmail(who[0]?.email ?? "") };
}

async function requestClient() {
  const [{ getRequest }, { currentSocketAddress }, { lanClientFor }] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("./client-peer.ts"),
    import("./lan-only.server.ts"),
  ]);
  let headers = new Headers();
  try {
    headers = getRequest()?.headers ?? headers;
  } catch {
    headers = new Headers();
  }
  return lanClientFor(headers, currentSocketAddress());
}

/** The switch as this person sees it. Owners only get the details; everyone else gets canChange:false. */
export const getLanOnly = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const seat = await seatFor(context.userId);
    if (!canSetLanOnly(seat)) {
      return { canChange: false as const, enabled: false, cidrs: [] as string[], defaults: [...DEFAULT_LAN_CIDRS], forcedOff: false, yourAddress: "", yourAddressInside: false, scope: LAN_ONLY_SCOPE };
    }
    const { loadLanOnlySetting } = await import("./lan-only.server.ts");
    const setting = await loadLanOnlySetting().catch(() => ({ enabled: false, cidrs: [...DEFAULT_LAN_CIDRS] }));
    const client = await requestClient();
    return {
      canChange: true as const,
      enabled: setting.enabled,
      cidrs: setting.cidrs,
      defaults: [...DEFAULT_LAN_CIDRS],
      forcedOff: lanOnlyForcedOff(process.env),
      yourAddress: client.kind === "console" ? "this server" : client.kind === "tunnel" ? "public tunnel" : client.ip,
      yourAddressInside: client.kind === "console" || (client.kind === "client" && ipInLanCidrs(client.ip, parseLanCidrList(setting.cidrs).cidrs)),
      scope: LAN_ONLY_SCOPE,
    };
  });

/**
 * Owner only, after step-up. Turning it on is refused when the address the
 * owner is saving from is outside the list, so a save cannot lock them out.
 */
export const setLanOnly = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ enabled: z.boolean(), cidrs: z.array(z.string().max(64)).max(64), grantId: z.string().max(80) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const [shopId, seat] = await Promise.all([shopIdFor(context.userId), seatFor(context.userId)]);
    if (!canSetLanOnly(seat)) throw new Error(LAN_ONLY_OWNER);
    const checked = validateLanCidrs(data.cidrs.length ? data.cidrs : [...DEFAULT_LAN_CIDRS]);
    if (!checked.ok) throw new Error(checked.message);
    if (data.enabled) {
      const client = await requestClient();
      if (savingLocksOut(client, parseLanCidrList(checked.cidrs).cidrs)) {
        throw new Error("Your own address is outside these networks. Add it, or save from a device on the local network.");
      }
    }
    const { value, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "lan_only.set", data.grantId, process.env, LAN_ONLY_SCOPE, async () => {
        // The row is install-wide: open the install policy for this transaction only.
        await q("select set_config('crok.install_scope', 'on', true)");
        await q(
          'insert into crok_lan_only (id, enabled, cidrs, updated_at, updated_by) values (1, $1, $2::text[], now(), $3) ' +
            "on conflict (id) do update set enabled = excluded.enabled, cidrs = excluded.cidrs, updated_at = now(), updated_by = excluded.updated_by",
          [data.enabled, checked.cidrs, context.userId],
        );
        return { ok: true as const, enabled: data.enabled, cidrs: checked.cidrs };
      }),
      { shopId, userId: context.userId },
    );
    const { clearLanOnlyCache } = await import("./lan-only.server.ts");
    clearLanOnlyCache();
    await noteChange(context.userId, "security", "{who} turned LAN-only mode " + (data.enabled ? "on" : "off") + ".");
    return { ...value, proof };
  });
