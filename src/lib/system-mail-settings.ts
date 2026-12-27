/**
 * Settings > System mail (owner/admin). The password is write-only: it is sealed before it is
 * stored and only "a password is saved" comes back. Env-provided secrets are never shown.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { SMTP_PRESETS, validFrom, validHost, type SmtpPreset } from "@/lib/system-mail-core";

export type SystemMailView = {
  canEdit: boolean;
  preset: SmtpPreset;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  fromAddress: string;
  enabled: boolean;
  /** Where mail goes right now: saved settings, SYSTEM_SMTP_* env, log only, or not set up. */
  active: "db" | "env" | "console" | "off";
  lastTest: { at: string; ok: boolean; message: string } | null;
};

async function gate(userId: string) {
  const { shopAccessFor, shopIdFor } = await import("@/lib/access");
  const me = await shopAccessFor(userId);
  const ok = me.isOwner || me.role === "owner" || me.role === "admin";
  if (!ok) throw new Error("Only an owner or admin can change system mail.");
  return { shopId: await shopIdFor(userId) };
}

export const getSystemMail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<SystemMailView> => {
    const { shopId } = await gate(context.userId);
    const { getSql } = await import("@/lib/db");
    const { resolveChannel } = await import("@/lib/system-mail.server");
    const sql = await getSql();
    let r: Record<string, unknown> | undefined;
    try {
      r = (await sql.query(`select * from system_mail_settings where shop_id = $1`, [shopId]))[0] as Record<string, unknown> | undefined;
    } catch {
      r = undefined;
    }
    const resolved = await resolveChannel("system", shopId);
    return {
      canEdit: true,
      preset: (String(r?.preset ?? "custom") in SMTP_PRESETS ? String(r?.preset ?? "custom") : "custom") as SmtpPreset,
      host: String(r?.host ?? ""),
      port: Number(r?.port ?? 587),
      username: String(r?.username ?? ""),
      hasPassword: Boolean(r?.password_sealed),
      fromAddress: String(r?.from_address ?? ""),
      enabled: Boolean(r?.enabled),
      active: resolved.mode === "smtp" ? resolved.source : resolved.mode,
      lastTest: r?.last_test_at ? { at: new Date(String(r.last_test_at)).toISOString(), ok: Boolean(r.last_test_ok), message: String(r.last_test_message ?? "") } : null,
    };
  });

const SaveInput = z.object({
  preset: z.enum(Object.keys(SMTP_PRESETS) as [SmtpPreset, ...SmtpPreset[]]),
  host: z.string().max(253),
  port: z.number().int().min(1).max(65535),
  username: z.string().max(320),
  /** Empty = keep the saved password. */
  password: z.string().max(1024),
  clearPassword: z.boolean().default(false),
  fromAddress: z.string().max(320),
  enabled: z.boolean(),
});

export const saveSystemMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) => SaveInput.parse(input))
  .handler(async ({ context, data }) => {
    const { shopId } = await gate(context.userId);
    if (data.enabled) {
      if (!validHost(data.host)) throw new Error("Enter the SMTP server name, like smtp-relay.brevo.com.");
      if (!validFrom(data.fromAddress)) throw new Error('Enter a From address, like "Your Company <no-reply@example.com>".');
    }
    const { getSql } = await import("@/lib/db");
    const { sealSecret, resealIfNeeded } = await import("@/lib/system-mail-secret");
    const sql = await getSql();
    let sealed = data.password ? sealSecret(data.password) : null;
    if (!sealed && !data.clearPassword) {
      try {
        const prev = (await sql.query<{ password_sealed: string }>(
          `select password_sealed from system_mail_settings where shop_id = $1`,
          [shopId],
        ))[0]?.password_sealed;
        const next = prev ? resealIfNeeded(prev) : null;
        if (next) sealed = next;
      } catch {
        /* keep the stored blob when it cannot be read */
      }
    }
    await sql.query(
      `insert into system_mail_settings (shop_id, preset, host, port, username, password_sealed, from_address, enabled, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,coalesce($6,''),$7,$8,$9,now())
       on conflict (shop_id) do update set preset = excluded.preset, host = excluded.host, port = excluded.port,
         username = excluded.username,
         password_sealed = case when $10 then '' when $6 is null then system_mail_settings.password_sealed else excluded.password_sealed end,
         from_address = excluded.from_address, enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`,
      [shopId, data.preset, data.host.trim(), data.port, data.username.trim(), sealed, data.fromAddress.trim(), data.enabled, context.userId, data.clearPassword],
    );
    return { ok: true as const };
  });

export const testSystemMail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) => z.object({ to: z.string().email().max(320) }).parse(input))
  .handler(async ({ context, data }) => {
    const { assertDiagnosticsWrite, diagnosticsSeatFor } = await import("@/lib/install-ops.server");
    const { diagnosticsAccess } = await import("@/lib/install-ops");
    const seat = await diagnosticsSeatFor(context.userId);
    const mode = diagnosticsAccess(seat);
    // A business owner is read-only on Diagnostics, including this test. The software owner, IT admin, and developer may send it.
    // A shop admin who is not those seats can still test from Shop desk settings.
    if (mode === "read") await assertDiagnosticsWrite(context.userId);
    let shopId: string;
    if (mode === "write") {
      const { shopIdFor } = await import("@/lib/access");
      shopId = await shopIdFor(context.userId);
    } else {
      shopId = (await gate(context.userId)).shopId;
    }
    const { sendSystemMail } = await import("@/lib/system-mail.server");
    const { getSql } = await import("@/lib/db");
    let ok = true;
    let message = "";
    try {
      const st = await sendSystemMail("system", {
        to: data.to,
        subject: "CROK system mail test",
        text: "This is a test from CROK system mail. If you got it, password resets and notifications can reach your people.",
      }, { shopId, immediate: true });
      message = st === "logged" ? "Written to the server log (log-only mode)." : `Sent to ${data.to}.`;
    } catch (e) {
      ok = false;
      // SMTP errors can echo the username but never the password; cap the length.
      message = String((e as Error).message ?? e).slice(0, 300);
    }
    try {
      const sql = await getSql();
      await sql.query(`update system_mail_settings set last_test_at = now(), last_test_ok = $2, last_test_message = $3 where shop_id = $1`, [shopId, ok, message]);
    } catch { /* table not migrated yet */ }
    return { ok, message };
  });
