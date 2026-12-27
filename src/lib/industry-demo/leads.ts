/**
 * Demo signup leads.
 *
 * When a prospect confirms the email on the Try a demo page, the signup is
 * copied into the CRM of the "leads shop": one account, one contact, and one
 * lead-stage opportunity whose Source is "Demo", plus a timeline note with the
 * details. The copy is made with the CRM's own tables, in the leads shop, so
 * the demo wipe (which only names the expired demo shop) never touches it.
 * Nothing here deletes a lead and nothing expires one.
 *
 * demo_lead is the ledger that makes a retry harmless (one row per signup) and
 * remembers whether the owner was emailed. The owner email is sent after the
 * confirmation commits, and a failure there is only logged: the prospect's
 * demo does not depend on it. The prospect is never emailed anything new.
 */
import { DEMO_LEAD_SOURCE } from "../crm-core.ts";
import { MAIN_COMPANY_SHOP_ID } from "../shop-switch-core.ts";
import { industryDemoById } from "./registry.ts";
import type { Q } from "./core.ts";

export { DEMO_LEAD_SOURCE };
/** Author and creator stamped on rows the signup writes. Not a user id. */
export const DEMO_LEAD_ACTOR = "demo-signup";
export const DEMO_LEAD_ACTOR_NAME = "Demo signup";
export const DEMO_LEAD_MESSAGE_MAX = 1000;
export const DEMO_LEAD_MESSAGE_TOO_LONG = `Keep your message to ${DEMO_LEAD_MESSAGE_MAX} characters or fewer.`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * Plain text only. Control characters go, line breaks are normalized, and the
 * ends are trimmed. Nothing is turned into markup: every screen shows it as
 * text and the owner email is plain text.
 */
export function cleanLeadMessage(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, error: "Enter your message as text." };
  const value = raw.replace(CONTROL, "").replace(/\r\n?/g, "\n").trim();
  if (value.length > DEMO_LEAD_MESSAGE_MAX) return { ok: false, error: DEMO_LEAD_MESSAGE_TOO_LONG };
  return { ok: true, value };
}

/** One line, no line breaks, for a subject or a name field. */
export function oneLine(value: string, max: number): string {
  const text = value.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export type DemoLeadInput = {
  signupId: number;
  email: string;
  name: string;
  industryId: string;
  wantsContact: boolean;
  message: string;
  signedUpAt: Date;
  verifiedAt: Date;
};

export type DemoLeadResult = { created: boolean; leadId: string; shopId: string; opportunityId: string | null };

export type DemoLeadSettings = { shopId: string; alertEmail: string };

export async function readLeadSettings(q: Q): Promise<DemoLeadSettings> {
  const rows = await q<{ shop_id: string; alert_email: string }>(
    `select shop_id, alert_email from demo_lead_settings where id = true`,
  );
  return { shopId: String(rows[0]?.shop_id ?? "").trim(), alertEmail: String(rows[0]?.alert_email ?? "").trim() };
}

async function companyShops(q: Q): Promise<string[]> {
  const rows = await q<{ shop_id: string }>(`select btrim(shop_id) as shop_id from company where btrim(shop_id) <> '' order by id`);
  return rows.map((row) => row.shop_id).filter(Boolean);
}

/** A demo company's private shop can never receive leads. */
async function isDemoShop(q: Q, shopId: string): Promise<boolean> {
  const rows = await q<{ n: number }>(`select count(*)::int as n from demo_company where shop_id = $1`, [shopId]);
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * The software owner's own shop: company shop 10000 when this install has it,
 * else the owner's first active seat, else the only company shop. Null when
 * none of those exist.
 */
export async function ownerHomeShop(q: Q, owners: readonly string[]): Promise<string | null> {
  const companies = await companyShops(q);
  if (companies.includes(MAIN_COMPANY_SHOP_ID)) return MAIN_COMPANY_SHOP_ID;
  const emails = owners.map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (emails.length) {
    const seat = await q<{ shop_id: string }>(
      `select e.shop_id
         from employees e
        where e.active = true and lower(e.email) = any($1::text[]) and btrim(e.shop_id) <> ''
        order by e.id
        limit 1`,
      [emails],
    );
    if (seat[0]?.shop_id) return seat[0].shop_id;
  }
  return companies.length === 1 ? companies[0]! : null;
}

/** The configured leads shop, else the software owner's own shop. Null when there is nowhere safe to put a lead. */
export async function leadsShopId(q: Q, owners: readonly string[]): Promise<string | null> {
  const settings = await readLeadSettings(q);
  if (settings.shopId) {
    const known = (await companyShops(q)).includes(settings.shopId);
    if (known && !(await isDemoShop(q, settings.shopId))) return settings.shopId;
    return null;
  }
  const home = await ownerHomeShop(q, owners);
  if (!home || (await isDemoShop(q, home))) return null;
  return home;
}

/** Who is emailed: the saved address, else the software owner. Null when neither is usable. */
export function alertRecipient(settings: DemoLeadSettings, owners: readonly string[]): string | null {
  const saved = settings.alertEmail.trim().toLowerCase();
  if (saved && EMAIL_RE.test(saved)) return saved;
  const owner = owners.map((email) => email.trim().toLowerCase()).find((email) => EMAIL_RE.test(email));
  return owner ?? null;
}

export function leadNoteBody(lead: Pick<DemoLeadInput, "wantsContact" | "message" | "signedUpAt" | "verifiedAt">, industryLabel: string): string {
  const lines = [
    `Signed up on the Try a demo page for the ${industryLabel} demo.`,
    `Signed up: ${etDateTime(lead.signedUpAt)}`,
    `Email confirmed: yes, ${etDateTime(lead.verifiedAt)}`,
    `Asked to be contacted: ${lead.wantsContact ? "yes" : "no"}`,
    lead.message ? `Message from the visitor:\n${lead.message}` : "Message from the visitor: none",
  ];
  return lines.join("\n");
}

const ET = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** The shop's clock (Eastern). The server has no device clock; this is never labeled UTC. */
export function etDateTime(value: Date): string {
  return `${ET.format(value)} ET`;
}

/**
 * Add the signup to the leads shop's CRM. Safe to call again for the same
 * signup: it returns the lead already there. Runs inside a savepoint, so a
 * failure leaves the caller's transaction (the demo confirmation) intact.
 * Returns null when no leads shop can be found or anything failed.
 */
export async function recordDemoLead(q: Q, input: DemoLeadInput, owners: readonly string[]): Promise<DemoLeadResult | null> {
  const email = input.email.trim().toLowerCase();
  const label = industryDemoById(input.industryId)?.label ?? input.industryId;
  // Inside the confirmation's transaction a failure rolls back to here and the demo still opens.
  // Outside a transaction (a bare connection) there is no savepoint to take.
  let guarded = true;
  try {
    await q(`savepoint crok_demo_lead`);
  } catch {
    guarded = false;
  }
  // The two lead tables are forced row security. The visitor has no shop, so the
  // install scope is on for this step only and put back after.
  const before = (await q<{ v: string | null }>(`select current_setting('crok.install_scope', true) as v`))[0]?.v ?? "";
  const scope = (value: string) => q(`select set_config('crok.install_scope', $1, true)`, [value]);
  await scope("on");
  const release = async () => {
    await scope(before);
    if (guarded) await q(`release savepoint crok_demo_lead`);
  };
  try {
    const shopId = await leadsShopId(q, owners);
    if (!shopId) {
      await release();
      return null;
    }
    const made = await q<{ id: string }>(
      `insert into demo_lead (shop_id, signup_id, email, name, industry_id, wants_contact, message, signed_up_at, verified_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (signup_id, lower(email)) do nothing
       returning id`,
      [
        shopId,
        input.signupId,
        email,
        input.name,
        input.industryId,
        input.wantsContact,
        input.message,
        input.signedUpAt.toISOString(),
        input.verifiedAt.toISOString(),
      ],
    );
    if (!made[0]) {
      const have = await q<{ id: string; shop_id: string; opportunity_id: string | null }>(
        `select id, shop_id, opportunity_id from demo_lead where signup_id = $1 and lower(email) = $2`,
        [input.signupId, email],
      );
      await release();
      const row = have[0];
      return row ? { created: false, leadId: row.id, shopId: row.shop_id, opportunityId: row.opportunity_id } : null;
    }
    const leadId = made[0].id;

    // One CRM account per email. A second signup adds an opportunity to it.
    let accountId = "";
    const prior = await q<{ account_id: string }>(
      `select l.account_id
         from demo_lead l
         join crm_accounts a on a.id = l.account_id and a.shop_id = l.shop_id
        where l.shop_id = $1 and lower(l.email) = $2 and l.account_id is not null and l.id <> $3
        order by l.created_at desc
        limit 1`,
      [shopId, email, leadId],
    );
    let contactId = "";
    if (prior[0]) {
      accountId = prior[0].account_id;
      const contact = await q<{ id: string }>(
        `select id from crm_contacts where shop_id = $1 and account_id = $2 and lower(email) = $3 order by created_at limit 1`,
        [shopId, accountId, email],
      );
      contactId = contact[0]?.id ?? "";
    } else {
      const account = await q<{ id: string }>(
        `insert into crm_accounts (shop_id, name, kind, industry, notes, created_by)
         values ($1, $2, 'prospect', $3, $4, $5) returning id`,
        [shopId, oneLine(input.name, 200), oneLine(label, 200), `Came in through the Try a demo page. ${email}`, DEMO_LEAD_ACTOR],
      );
      accountId = account[0]!.id;
    }
    if (!contactId) {
      const contact = await q<{ id: string }>(
        `insert into crm_contacts (shop_id, account_id, name, email, notes, created_by, sort_order)
         values ($1, $2, $3, $4, '', $5,
           (select coalesce(max(sort_order), 0) + 1 from crm_contacts where shop_id = $1 and account_id = $2))
         returning id`,
        [shopId, accountId, oneLine(input.name, 200), email, DEMO_LEAD_ACTOR],
      );
      contactId = contact[0]!.id;
    }
    const opp = await q<{ id: string }>(
      `insert into crm_opportunities (shop_id, account_id, contact_id, name, stage, source, owner_user_id, owner_name)
       values ($1, $2, $3, $4, 'lead', $5, $6, $7) returning id`,
      [shopId, accountId, contactId, oneLine(`Demo signup: ${label}`, 200), DEMO_LEAD_SOURCE, DEMO_LEAD_ACTOR, DEMO_LEAD_ACTOR_NAME],
    );
    const opportunityId = opp[0]!.id;
    await q(
      `insert into crm_activities (shop_id, account_id, opportunity_id, contact_id, kind, body, author_user_id, author_name)
       values ($1, $2, $3, $4, 'note', $5, $6, $7)`,
      [shopId, accountId, opportunityId, contactId, leadNoteBody(input, label), DEMO_LEAD_ACTOR, DEMO_LEAD_ACTOR_NAME],
    );
    await q(`update demo_lead set account_id = $2, opportunity_id = $3 where id = $1`, [leadId, accountId, opportunityId]);
    await release();
    return { created: true, leadId, shopId, opportunityId };
  } catch (err) {
    if (guarded) {
      try {
        await q(`rollback to savepoint crok_demo_lead`);
        await q(`release savepoint crok_demo_lead`);
      } catch {
        throw err;
      }
    }
    await scope(before).catch(() => undefined);
    console.error("[crok-demo-lead] could not add the signup to the CRM:", err instanceof Error ? err.message : err);
    return null;
  }
}

export type LeadAlertRow = {
  id: string;
  shop_id: string;
  email: string;
  name: string;
  industry_id: string;
  wants_contact: boolean;
  message: string;
  signed_up_at: string | Date;
  opportunity_id: string | null;
};

export function leadAlertMail(row: LeadAlertRow, linkBase: string): { subject: string; text: string } {
  const label = industryDemoById(row.industry_id)?.label ?? row.industry_id;
  const name = oneLine(row.name, 80);
  const subject = oneLine(`New CROK demo signup: ${name} (${label})${row.wants_contact ? ", wants contact" : ""}`, 150);
  const link = row.opportunity_id ? `${linkBase.replace(/\/+$/, "")}/crm?opp=${row.opportunity_id}` : `${linkBase.replace(/\/+$/, "")}/crm`;
  const text = [
    "Someone confirmed their email on the Try a demo page.",
    "",
    `Name: ${name}`,
    `Email: ${row.email}`,
    `Industry demo: ${label}`,
    `Signed up: ${etDateTime(new Date(row.signed_up_at))}`,
    "Email confirmed: yes",
    `Asked to be contacted: ${row.wants_contact ? "yes" : "no"}`,
    row.message ? `Message (typed by the visitor, not checked):\n${row.message}` : "Message: none",
    "",
    "Open the lead in the CRM (Source: Demo):",
    link,
    "",
    `To reply, open the lead and use the email address on it, or write to ${row.email}.`,
  ].join("\n");
  return { subject, text };
}

export type LeadAlertDeps = {
  /**
   * Runs the callback in one transaction with crok.install_scope = 'on' (the
   * lead tables are forced row security and the queue spans shops). The mail
   * itself is never sent inside it.
   */
  run: <T>(fn: (q: Q) => Promise<T>) => Promise<T>;
  now: Date;
  linkBase: string;
  owners: readonly string[];
  sendMail: (to: string, subject: string, text: string) => Promise<void>;
};

/**
 * Email the owner about each lead not yet announced. Safe to call any time and
 * any number of times: leads are claimed (alerted_at set) in one short
 * transaction before any mail goes out, and a claim is released when its send
 * fails so a later call tries again. Never throws. Returns how many mails went out.
 */
export async function sendDemoLeadAlerts(deps: LeadAlertDeps): Promise<number> {
  let sent = 0;
  try {
    const claimed = await deps.run(async (q) => {
      const to = alertRecipient(await readLeadSettings(q), deps.owners);
      if (!to || !deps.linkBase) return null;
      const rows = await q<LeadAlertRow>(
        `update demo_lead set alerted_at = $1
          where id in (select id from demo_lead where alerted_at is null order by created_at limit 10 for update skip locked)
          returning id, shop_id, email, name, industry_id, wants_contact, message, signed_up_at, opportunity_id`,
        [deps.now.toISOString()],
      );
      return { to, rows: rows.sort((x, y) => new Date(x.signed_up_at).getTime() - new Date(y.signed_up_at).getTime()) };
    });
    for (const row of claimed?.rows ?? []) {
      try {
        const mail = leadAlertMail(row, deps.linkBase);
        await deps.sendMail(claimed!.to, mail.subject, mail.text);
        sent += 1;
      } catch (err) {
        console.error("[crok-demo-lead] owner alert not sent:", err instanceof Error ? err.message : err);
        try {
          await deps.run((q) => q(`update demo_lead set alerted_at = null where id = $1`, [row.id]));
        } catch (releaseErr) {
          console.error("[crok-demo-lead] could not release the alert claim:", releaseErr instanceof Error ? releaseErr.message : releaseErr);
        }
      }
    }
  } catch (err) {
    console.error("[crok-demo-lead] owner alert failed:", err instanceof Error ? err.message : err);
  }
  return sent;
}

export type LeadSettingsView = {
  canManage: boolean;
  /** Saved choice. Blank means the software owner's own shop. */
  shopId: string;
  alertEmail: string;
  /** Where a lead lands right now, or null when nowhere is safe. */
  effectiveShopId: string | null;
  /** Who is emailed right now, or null. */
  effectiveAlertEmail: string | null;
  shops: { shopId: string; name: string }[];
};

export const DEMO_LEAD_NOT_OWNER = "Only the software owner can change where demo signups go.";

export async function readLeadSettingsView(q: Q, owners: readonly string[], canManage: boolean): Promise<LeadSettingsView> {
  if (!canManage) {
    return { canManage: false, shopId: "", alertEmail: "", effectiveShopId: null, effectiveAlertEmail: null, shops: [] };
  }
  const settings = await readLeadSettings(q);
  const rows = await q<{ name: string; shop_id: string }>(
    `select name, btrim(shop_id) as shop_id from company where btrim(shop_id) <> '' order by id`,
  );
  const demo = await q<{ shop_id: string }>(`select shop_id from demo_company`);
  const skip = new Set(demo.map((row) => row.shop_id));
  return {
    canManage: true,
    shopId: settings.shopId,
    alertEmail: settings.alertEmail,
    effectiveShopId: await leadsShopId(q, owners),
    effectiveAlertEmail: alertRecipient(settings, owners),
    shops: rows.filter((row) => !skip.has(row.shop_id)).map((row) => ({ shopId: row.shop_id, name: row.name ?? "" })),
  };
}

/** Owner only. A blank shop means "my own shop". A blank address means "the software owner". */
export async function saveLeadSettings(
  q: Q,
  input: { shopId: string; alertEmail: string; by: string; canManage: boolean },
): Promise<void> {
  if (!input.canManage) throw new Error(DEMO_LEAD_NOT_OWNER);
  const shopId = input.shopId.trim();
  const alertEmail = input.alertEmail.trim().toLowerCase();
  if (shopId) {
    const known = (await companyShops(q)).includes(shopId);
    if (!known || (await isDemoShop(q, shopId))) throw new Error("Pick one of your company shops.");
  }
  if (alertEmail && (!EMAIL_RE.test(alertEmail) || alertEmail.length > 320)) throw new Error("That email address does not look right.");
  await q(
    `insert into demo_lead_settings (id, shop_id, alert_email, updated_by, updated_at)
     values (true, $1, $2, $3, now())
     on conflict (id) do update
       set shop_id = excluded.shop_id, alert_email = excluded.alert_email,
           updated_by = excluded.updated_by, updated_at = now()`,
    [shopId, alertEmail, input.by],
  );
}
