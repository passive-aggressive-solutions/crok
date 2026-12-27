import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import type { Mailbox, MessageDetail, MessagePage } from "@/lib/mail/jmap";
import type { MailMode, MailSettings } from "@/lib/mail/settings-core";
import { requireCleanUpload } from "./file-scan.ts";
import { uploadMaxBytes, uploadMaxLabel } from "./upload-limit.ts";

/**
 * ME > Inbox and Mail settings server functions. Every call is signed in
 * (authMiddleware); the company (shop) and admin flag are resolved on the
 * server from the verified user. Mailbox calls act only on the caller's own
 * stored mailbox; settings writes are admin-only. With MAIL_ENABLED unset,
 * the status calls report "off" and everything else refuses before touching
 * the database or the network.
 */

export type MailStatus =
  | { state: "off"; reason: string; isAdmin?: boolean }
  | { state: "company-off"; isAdmin: boolean }
  | { state: "coming"; mode: MailMode; isAdmin: boolean }
  /** BYOP "use their app": CROK can't read this mailbox; show where mail lives and link out. */
  | { state: "external"; isAdmin: boolean; provider: string; addresses: string[] }
  | {
      state: "unlinked";
      mode: MailMode;
      isAdmin: boolean;
      domain: string;
      loginWith: "email" | "custom";
      canProvision: boolean;
      /** BYOP preset id when the company picked one (e.g. "proton" for Proton Mail Bridge). */
      provider?: string;
    }
  | { state: "ready"; mode: MailMode; isAdmin: boolean; address: string; provisioned: boolean };

/** Every mail server function starts here: home network or overlay VPN only, then the mail service. */
async function svc() {
  const { assertMailNetwork } = await import("@/lib/mail-network.server");
  await assertMailNetwork();
  return import("@/lib/mail/service.server");
}

function friendly(err: unknown): never {
  if (err instanceof Error) throw new Error(err.message);
  throw new Error("Mail request failed.");
}

export const getMailStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MailStatus> => {
    const s = await svc();
    const { mailConfigProblem } = await import("@/lib/mail/config");
    const { MODE_READY, loadUserAccount } = await import("@/lib/mail/settings-core");
    const c = s.mailConfig();
    const problem = mailConfigProblem(c);
    if (problem) return { state: "off", reason: problem };
    const who = await s.caller(context.userId);
    const settings = await s.companySettings(c, who.shopId).catch(friendly);
    if (settings.mode === "off") return { state: "company-off", isAdmin: who.isAdmin };
    if (settings.mode === "app")
      return { state: "external", isAdmin: who.isAdmin, provider: settings.config.provider, addresses: settings.config.addresses };
    if (!MODE_READY[settings.mode]) return { state: "coming", mode: settings.mode, isAdmin: who.isAdmin };
    const a = await loadUserAccount(await s.db(who), s.sealer(c), who.shopId, context.userId).catch(friendly);
    if (!a || a.mode !== settings.mode)
      return {
        state: "unlinked",
        mode: settings.mode,
        isAdmin: who.isAdmin,
        domain: settings.mode === "imap" || settings.mode === "crok" || settings.mode === "microsoft365" ? settings.config.domain : "",
        loginWith: settings.mode === "imap" ? settings.config.loginWith : "email",
        canProvision: s.canProvision(c, settings),
        ...(settings.mode === "imap" && settings.config.provider ? { provider: settings.config.provider } : {}),
      };
    return { state: "ready", mode: settings.mode, isAdmin: who.isAdmin, address: a.address, provisioned: a.provisioned };
  });

// ---------------- company settings (admin) ----------------

export type MailSettingsView = {
  enabled: boolean;
  reason?: string;
  isAdmin: boolean;
  hostedAvailable: boolean;
  hostedBase: string;
  settings: MailSettings;
  hostedUsed?: number;
  /** The admin's company id: the step-up scope for Re-pin certificate. */
  shopId?: string;
};

export const getMailSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<MailSettingsView> => {
    const s = await svc();
    const { mailConfigProblem, hostedProblem } = await import("@/lib/mail/config");
    const { countHostedAccounts } = await import("@/lib/mail/settings-core");
    const c = s.mailConfig();
    const problem = mailConfigProblem(c);
    if (problem) return { enabled: false, reason: problem, isAdmin: false, hostedAvailable: false, hostedBase: c.hostedBase, settings: { mode: "off" } };
    const who = await s.caller(context.userId);
    if (!who.isAdmin) throw new Error("Only a company admin can see mail settings.");
    const settings = await s.companySettings(c, who.shopId);
    return {
      enabled: true,
      isAdmin: true,
      hostedAvailable: !hostedProblem(c),
      hostedBase: c.hostedBase,
      settings,
      // Seat count is company-wide (a number only); mailbox links stay private to each person.
      hostedUsed: settings.mode === "crok" ? await countHostedAccounts(await s.db({ ...who, wide: true }), who.shopId) : undefined,
      shopId: who.shopId,
    };
  });

export const saveMailSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      mode: z.enum(["off", "imap", "microsoft365", "google", "crok", "app"]),
      config: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean()])).optional(),
      secrets: z.object({ clientSecret: z.string().max(512).optional(), relaySecret: z.string().max(512).optional() }).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const s = await svc();
    const { hostedProblem } = await import("@/lib/mail/config");
    const core = await import("@/lib/mail/settings-core");
    const c = s.requireMail();
    const who = await s.caller(context.userId);
    if (!who.isAdmin) throw new Error("Only a company admin can change mail settings.");
    if (data.mode === "crok") {
      const hp = hostedProblem(c);
      if (hp) throw new Error(hp);
    }
    if (data.mode === "imap") {
      const n = core.normalizeSettings(data, c.hostedBase);
      if (n.mode === "imap")
        await s.assertSavedMailHosts(n.config.provider, n.config.imapHost, n.config.smtpHost).catch(friendly);
    }
    const removed = await core
      // Admin save: company-wide, because a mode change forgets every mailbox link in the company.
      .saveSettings(await s.db({ ...who, wide: true }), who, data, {
        sealer: s.sealer(c),
        hostedBase: c.hostedBase,
        newToken: s.newVerifyToken,
        // Proton Mail Bridge: the first save pins the certificate Bridge presents (trust on first use).
        pinBridge: (cfg, userId) => s.readBridgePin(cfg, userId),
      })
      .catch(friendly);
    if (removed?.length) await s.dropRoutingRules(removed);
    return { ok: true };
  });

// ---------------- Proton Mail Bridge certificate pin (admin) ----------------

async function bridgeAdmin(userId: string) {
  const s = await svc();
  const c = s.requireMail();
  const who = await s.caller(userId);
  if (!who.isAdmin) throw new Error("Only a company admin can re-pin the Bridge certificate.");
  const settings = await s.companySettings(c, who.shopId);
  if (settings.mode !== "imap" || !settings.config.provider) throw new Error("Save the Proton Mail Bridge settings first.");
  return { s, who, config: settings.config };
}

/** What Bridge presents right now, next to what is pinned. Read-only; no sign-in is sent to Bridge. */
export const previewBridgeCertificate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { s, config } = await bridgeAdmin(context.userId).catch(friendly);
    const now = await s.readBridgePin(config, context.userId).catch(friendly);
    return {
      presented: { imap: now.imap.sha256, smtp: now.smtp.sha256 },
      pinned: config.tlsPin ? { imap: config.tlsPin.imap.sha256, smtp: config.tlsPin.smtp.sha256 } : null,
    };
  });

/**
 * Re-pin certificate: replaces the pin with what Bridge presents now. Spends
 * the mail.repin step-up. The admin confirms the fingerprints they reviewed;
 * if Bridge shows anything else by the time of the commit, nothing is pinned.
 */
export const repinBridgeCertificate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ grantId: z.string().max(80).optional(), imap: z.string().max(200), smtp: z.string().max(200) }))
  .handler(async ({ context, data }) => {
    const { fingerprintsMatch } = await import("@/lib/mail/tls-pin");
    const { saveBridgePin } = await import("@/lib/mail/settings-core");
    const { inShopTransaction } = await import("@/lib/shop-tx");
    const { commitMajorStep } = await import("@/lib/auth/mfa-methods-core");
    const { s, who, config } = await bridgeAdmin(context.userId).catch(friendly);
    const pin = await s.readBridgePin(config, context.userId).catch(friendly);
    if (!fingerprintsMatch(data.imap, pin.imap.sha256) || !fingerprintsMatch(data.smtp, pin.smtp.sha256))
      throw new Error("Bridge's certificate changed after you reviewed it. Nothing was pinned. Review it again.");
    await inShopTransaction(
      (q) => commitMajorStep(q, context.userId, "mail.repin", data.grantId ?? "", process.env, who.shopId, () => saveBridgePin(q, who, pin)),
      { shopId: who.shopId, userId: context.userId },
    ).catch(friendly);
    return { ok: true as const, imap: pin.imap.sha256, smtp: pin.smtp.sha256 };
  });

export const verifyMailDomain = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const s = await svc();
    return { verified: await s.verifyDomainFor(context.userId).catch(friendly) };
  });

// ---------------- the caller's own mailbox ----------------

export const provisionMailbox = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const s = await svc();
    return { address: await s.provisionFor(context.userId).catch(friendly) };
  });

export const connectMailbox = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ address: z.string().email().max(254), login: z.string().max(254).optional(), secret: z.string().min(1).max(512) }))
  .handler(async ({ context, data }) => {
    const s = await svc();
    return { address: await s.connectFor(context.userId, data).catch(friendly) };
  });

/** Microsoft 365: returns the Entra sign-in URL (PKCE + signed state bound to this user and company). */
export const startMicrosoftSignIn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const s = await svc();
    const { getRequest } = await import("@tanstack/react-start/server");
    const origin = new URL(getRequest().url).origin;
    return { url: await s.startMicrosoftFor(context.userId, origin).catch(friendly) };
  });

/** Forget the stored mailbox credential / Microsoft tokens for the caller. */
export const disconnectMailbox = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const s = await svc();
    const { deleteUserAccount } = await import("@/lib/mail/settings-core");
    s.requireMail();
    const who = await s.caller(context.userId);
    const hosted = await deleteUserAccount(await s.db(who), who.shopId, context.userId);
    if (hosted) await s.dropRoutingRules([hosted]);
    return { ok: true };
  });

async function mine(userId: string) {
  return (await svc()).userMail(userId).catch(friendly);
}

export const listMailboxes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Mailbox[]> => {
    const { adapter } = await mine(context.userId);
    return adapter.mailboxes().catch(friendly);
  });

const Id = z.string().min(1).max(1024);

export const listMessages = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      mailboxId: Id.optional(),
      search: z.string().max(200).optional(),
      position: z.number().int().min(0).max(100_000).optional(),
    }),
  )
  .handler(async ({ context, data }): Promise<MessagePage> => {
    const { adapter } = await mine(context.userId);
    return adapter.list({ ...data, limit: 50 }).catch(friendly);
  });

export type OpenedMessage = MessageDetail & { safeHtml: string | null; blockedImages: number };

export const getMessage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, allowRemote: z.boolean().optional(), markRead: z.boolean().optional() }))
  .handler(async ({ context, data }): Promise<OpenedMessage> => {
    const { adapter } = await mine(context.userId);
    const m = await adapter.get(data.id).catch(friendly);
    if (!m) throw new Error("That message is gone.");
    if (data.markRead !== false && m.unread) {
      await adapter.setKeywords([m.id], { seen: true }).catch(() => undefined);
      m.unread = false;
    }
    const { sanitizeMailHtml, mailFrameDoc } = await import("@/lib/mail/sanitize");
    let safeHtml: string | null = null;
    let blockedImages = 0;
    if (m.html) {
      const r = sanitizeMailHtml(m.html, { allowRemote: !!data.allowRemote });
      safeHtml = mailFrameDoc(r.html, !!data.allowRemote);
      blockedImages = r.blockedImages;
    }
    // The raw HTML never goes to the browser; only the sanitized document does.
    return { ...m, html: null, safeHtml, blockedImages };
  });

export const updateMessages = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      ids: z.array(Id).min(1).max(200),
      seen: z.boolean().optional(),
      flagged: z.boolean().optional(),
      moveTo: Id.optional(),
      destroy: z.boolean().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { adapter } = await mine(context.userId);
    if (data.seen !== undefined || data.flagged !== undefined)
      await adapter.setKeywords(data.ids, { seen: data.seen, flagged: data.flagged }).catch(friendly);
    if (data.destroy) await adapter.destroy(data.ids).catch(friendly);
    else if (data.moveTo) await adapter.move(data.ids, data.moveTo).catch(friendly);
    return { ok: true };
  });

/** 8 MB on the CROK server. */
export const MAIL_ATTACH_MAX = uploadMaxBytes();

export const getAttachment = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ messageId: Id, blobId: Id }))
  .handler(async ({ context, data }) => {
    const { adapter } = await mine(context.userId);
    const d = await adapter.download(data.messageId, data.blobId).catch(friendly);
    if (d.bytes.byteLength > MAIL_ATTACH_MAX) throw new Error(`That attachment is too large to open in CROK yet (over ${uploadMaxLabel()}).`);
    return { name: d.name, type: d.type, b64: Buffer.from(d.bytes).toString("base64") };
  });

const AddressList = z.string().max(5000);

export const sendMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      to: AddressList,
      cc: AddressList.optional(),
      bcc: AddressList.optional(),
      subject: z.string().max(998),
      text: z.string().max(500_000),
      inReplyTo: z.array(z.string().max(998)).max(50).optional(),
      references: z.array(z.string().max(998)).max(100).optional(),
      forwardAttachments: z
        .array(z.object({ messageId: Id, blobId: Id, name: z.string().max(255), type: z.string().max(255), size: z.number() }))
        .max(20)
        .optional(),
      uploads: z
        .array(z.object({ name: z.string().max(255), type: z.string().max(255), b64: z.string() }))
        .max(10)
        .optional(),
      source: z.object({ id: Id, kind: z.enum(["reply", "replyAll", "forward"]) }).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { parseAddressList } = await import("@/lib/mail/compose");
    const { adapter, account } = await mine(context.userId);
    const to = parseAddressList(data.to);
    const cc = parseAddressList(data.cc ?? "");
    const bcc = parseAddressList(data.bcc ?? "");
    if (!to.length && !cc.length && !bcc.length) throw new Error("Add at least one recipient.");
    let total = (data.forwardAttachments ?? []).reduce((n, f) => n + f.size, 0);
    const uploads = (data.uploads ?? []).map((u) => {
      const bytes = new Uint8Array(Buffer.from(u.b64, "base64"));
      total += bytes.byteLength;
      return { name: u.name, type: u.type, bytes };
    });
    if (total > MAIL_ATTACH_MAX * 2) throw new Error(`Attachments are limited to ${uploadMaxLabel()} of uploads per message for now.`);
    for (const file of uploads) await requireCleanUpload(file.bytes);
    const sql = await (await import("@/lib/db")).getSql();
    const { demoRecipientsAllowed } = await import("@/lib/industry-demo/core.ts");
    const { shopIdFor } = await import("@/lib/access");
    let ownerEmail: string | null = null;
    try {
      const shopId = await shopIdFor(context.userId);
      const demoOwner = await sql.query<{ owner_email: string }>(`select owner_email from demo_company where shop_id = $1`, [shopId]);
      ownerEmail = demoOwner[0]?.owner_email ?? null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/demo_company|does not exist|42P01/i.test(message)) throw err;
    }
    const mailGate = demoRecipientsAllowed(ownerEmail, [...to, ...cc, ...bcc].map((address) => address.email));
    if (!mailGate.ok) throw new Error(mailGate.reason);
    const who = await sql.query<{ name: string | null }>(`select name from "user" where id = $1 limit 1`, [context.userId]);
    return adapter
      .send({
        from: { name: who[0]?.name ?? null, email: account.address },
        to,
        cc,
        bcc,
        subject: data.subject,
        text: data.text,
        inReplyTo: data.inReplyTo,
        source: data.source,
        references: data.references,
        uploads,
        forwards: (data.forwardAttachments ?? []).map((f) => ({ messageId: f.messageId, attachmentId: f.blobId, name: f.name, type: f.type, size: f.size })),
      })
      .catch(friendly);
  });
