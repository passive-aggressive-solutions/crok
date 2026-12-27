/**
 * Diagnostics dependency report, and the per-shop maintenance switch.
 * The switch is a rank at or above Admin, or IT Admin. The server checks the role.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql, withTransaction } from "@/lib/db";
import { moduleTitle, MODULE_REGISTRY } from "@/lib/modules";
import { isOwnerEmail } from "@/lib/shop";
import { maintenanceAllowed } from "./registry.ts";
import { canSetModuleOffline } from "./roles.ts";
import { cleanOfflineNote, readOffline, shopIdForUser, writeModuleOffline, type StoreQuery } from "./store.ts";

async function editor(userId: string): Promise<{ shopId: string; ok: boolean; q: StoreQuery }> {
  const sql = await getSql();
  const q: StoreQuery = (text, params) => sql.query(text, params);
  const shopId = await shopIdForUser(q, userId);
  const who = await q<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [userId]).catch(() => []);
  const seats = await q<{ slug: string; label: string; rank: number | null; stored: boolean }>(
    `select e.role as slug, coalesce(r.label, '') as label, r.rank, (r.slug is not null) as stored
       from employees e
       left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
      where e.user_id = $1 and e.shop_id = $2 and e.active is not false
      limit 1`,
    [userId, shopId],
  ).catch(() => []);
  const seat = seats[0];
  return {
    shopId,
    ok: canSetModuleOffline({
      slug: seat?.slug ?? "",
      label: seat?.label ?? "",
      rank: seat?.rank == null ? null : Number(seat.rank),
      stored: Boolean(seat?.stored),
      isOwner: isOwnerEmail(who[0]?.email ?? ""),
    }),
    q,
  };
}

async function maintenanceSeat(userId: string) {
  const { diagnosticsSeatFor } = await import("@/lib/install-ops.server");
  const { diagnosticsAccess } = await import("@/lib/install-ops");
  const [seat, who] = await Promise.all([diagnosticsSeatFor(userId), editor(userId)]);
  const mode = diagnosticsAccess(seat);
  const canEdit = mode === "write" || (mode !== "read" && who.ok);
  return { mode, canEdit, who };
}

export const getDependencyReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
    await assertDiagnosticsRead(context.userId);
    const [{ reportForUser }, held] = await Promise.all([import("./hold.server.ts"), maintenanceSeat(context.userId)]);
    const report = await reportForUser(context.userId);
    return { ...report, canEdit: held.canEdit };
  });

export const getModuleHold = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ moduleId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const { impactForUser } = await import("./hold.server.ts");
    const impact = await impactForUser(context.userId, data.moduleId);
    if (!impact) return { blocked: false, title: "", message: "" };
    return { blocked: impact.blocked, title: impact.title, message: impact.message };
  });

export const getModuleOffline = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const held = await maintenanceSeat(context.userId);
    const who = held.who;
    if (!held.canEdit) return { canEdit: false, modules: [] as { moduleId: string; label: string; offline: boolean }[] };
    const rows = await readOffline(who.q, who.shopId).catch(() => []);
    const off = new Map(rows.map((row) => [row.moduleId, row.offline]));
    return {
      canEdit: true,
      modules: MODULE_REGISTRY.filter((mod) => maintenanceAllowed(mod.id)).map((mod) => ({
        moduleId: mod.id,
        label: moduleTitle(mod),
        offline: off.get(mod.id) === true,
      })),
    };
  });

export const setModuleOffline = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ moduleId: z.string().min(1).max(40), offline: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    if (!maintenanceAllowed(data.moduleId)) throw new Error("Diagnostics stays available.");
    const held = await maintenanceSeat(context.userId);
    const who = held.who;
    if (!held.canEdit) {
      if (held.mode === "read") {
        const { assertDiagnosticsWrite } = await import("@/lib/install-ops.server");
        await assertDiagnosticsWrite(context.userId);
      }
      throw new Error("Only an Admin or higher, or IT Admin, can change module maintenance.");
    }
    const note = cleanOfflineNote("");
    const mod = MODULE_REGISTRY.find((row) => row.id === data.moduleId);
    const label = mod ? moduleTitle(mod) : data.moduleId;
    const result = await withTransaction(async (tx) => {
      const q: StoreQuery = (text, params) => tx.query(text, params);
      return writeModuleOffline(q, {
        shopId: who.shopId,
        moduleId: data.moduleId,
        offline: data.offline,
        note,
        actorId: context.userId,
      });
    });
    if (result === "changed") {
      await noteChange(
        context.userId,
        "module",
        data.offline ? `{who} took ${label} offline for maintenance.` : `{who} brought ${label} back online.`,
      );
    }
    return { offline: data.offline };
  });
