/**
 * Demo signup leads: a confirmed Try a demo signup becomes a CRM lead in the
 * leads shop, the owner is emailed once, and the demo wipe never touches it.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Q } from "./industry-demo/core.ts";
import { demoShopId } from "./industry-demo/core.ts";
import { beginIndustryDemo, confirmIndustryDemo } from "./industry-demo/signup.ts";
import { wipeExpiredIndustryDemos } from "./industry-demo/wipe.ts";
import {
  DEMO_LEAD_MESSAGE_MAX,
  DEMO_LEAD_SOURCE,
  alertRecipient,
  cleanLeadMessage,
  leadAlertMail,
  leadsShopId,
  readLeadSettingsView,
  recordDemoLead,
  saveLeadSettings,
  sendDemoLeadAlerts,
} from "./industry-demo/leads.ts";

const root = join(import.meta.dirname, "..", "..");
const OWNER = "owner@example.com";
const LEADS_SHOP = "10000";

describe("demo lead rules", () => {
  it("keeps the message plain text and limits it to 1000 characters", () => {
    assert.deepEqual(cleanLeadMessage(undefined), { ok: true, value: "" });
    assert.deepEqual(cleanLeadMessage("  Call me\r\nafter 3\u0000  "), { ok: true, value: "Call me\nafter 3" });
    const markup = `<img src=x onerror=alert(1)> & "quotes"`;
    assert.deepEqual(cleanLeadMessage(markup), { ok: true, value: markup });
    assert.equal(cleanLeadMessage("x".repeat(DEMO_LEAD_MESSAGE_MAX)).ok, true);
    const long = cleanLeadMessage("x".repeat(DEMO_LEAD_MESSAGE_MAX + 1));
    assert.equal(long.ok, false);
    assert.equal(cleanLeadMessage(42).ok, false);
    assert.equal(DEMO_LEAD_MESSAGE_MAX, 1000);
  });

  it("emails the saved address, else the software owner", () => {
    assert.equal(alertRecipient({ shopId: "", alertEmail: "" }, [OWNER]), OWNER);
    assert.equal(alertRecipient({ shopId: "", alertEmail: "Sales@Shop.Example" }, [OWNER]), "sales@shop.example");
    assert.equal(alertRecipient({ shopId: "", alertEmail: "not an email" }, [OWNER]), OWNER);
    assert.equal(alertRecipient({ shopId: "", alertEmail: "" }, []), null);
  });

  it("writes the owner mail as plain text with the lead link and one-line subject", () => {
    const mail = leadAlertMail(
      {
        id: "lead-1",
        shop_id: LEADS_SHOP,
        email: "ada.north@mail.example",
        name: "Ada\r\nBcc: evil@x.example <b>North</b>",
        industry_id: "industrial-controls",
        wants_contact: true,
        message: "Please call.\n<script>alert(1)</script>",
        signed_up_at: "2026-12-08T20:04:00Z",
        opportunity_id: "11111111-2222-3333-4444-555555555555",
      },
      "https://crok.us.com/",
    );
    assert.doesNotMatch(mail.subject, /[\r\n]/);
    assert.match(mail.subject, /New CROK demo signup: Ada Bcc: evil@x\.example <b>North<\/b> \(/);
    assert.match(mail.subject, /wants contact/);
    assert.match(mail.text, /Email: ada\.north@mail\.example/);
    assert.match(mail.text, /Signed up: Dec 8, 2026, 3:04 PM ET/);
    assert.match(mail.text, /Asked to be contacted: yes/);
    assert.match(mail.text, /<script>alert\(1\)<\/script>/);
    assert.match(mail.text, /https:\/\/crok\.us\.com\/crm\?opp=11111111-2222-3333-4444-555555555555/);
    assert.doesNotMatch(mail.text, /UTC/);
  });

  it("is wired the way the brief asks", () => {
    const form = readFileSync(join(root, "src/components/demo-signup.tsx"), "utf8");
    assert.match(form, /I'd like someone to contact me/);
    assert.match(form, /data-testid="demo-message"/);
    assert.match(form, /maxLength=\{DEMO_NOTE_MAX\}/);
    assert.match(form, /DEMO_NOTE_MAX = 1000/);
    assert.doesNotMatch(form, /dangerouslySetInnerHTML/);
    const fn = readFileSync(join(root, "src/lib/industry-demo.ts"), "utf8");
    assert.match(fn, /wantsContact: z\.boolean\(\)\.optional\(\)/);
    assert.match(fn, /message: z\.string\(\)/);
    const reset = readFileSync(join(root, "src/lib/auth/reset.ts"), "utf8");
    assert.ok(reset.indexOf("withTransaction") < reset.indexOf("alertDemoLeads"), "the owner mail goes out after the commit");
    const desk = readFileSync(join(root, "src/components/crm-desk.tsx"), "utf8");
    assert.match(desk, /data-testid="crm-demo-lead-reply"/);
    assert.match(desk, /mailto:/);
    assert.doesNotMatch(desk, /dangerouslySetInnerHTML/);
    const server = readFileSync(join(root, "src/lib/demo-leads.ts"), "utf8");
    assert.equal((server.match(/authMiddleware\]/g) ?? []).length, 2);
    const mail = readFileSync(join(root, "src/lib/industry-demo/leads.server.ts"), "utf8");
    assert.match(mail, /sendSystemMail\("system"/);
  });

  it("never expires, sweeps, or emails the prospect, and the wipe never names the lead tables", () => {
    const leads = readFileSync(join(root, "src/lib/industry-demo/leads.ts"), "utf8");
    assert.doesNotMatch(leads, /delete\s+from|truncate|interval\s+'|expires_at|setInterval|setTimeout/i);
    assert.doesNotMatch(leads, /sendMail\(\s*(row\.email|email|input\.email)/);
    const wipe = readFileSync(join(root, "src/lib/industry-demo/wipe.ts"), "utf8");
    const plan = readFileSync(join(root, "src/lib/industry-demo/wipe-plan.ts"), "utf8");
    assert.doesNotMatch(`${wipe}\n${plan}`, /demo_lead|crm_/);
    const up = readFileSync(join(root, "migrations/0272_demo_leads.sql"), "utf8");
    assert.doesNotMatch(up, /\b(delete|drop|truncate)\b\s+(from|table)|interval|expires/i);
    const down = readFileSync(join(root, "migrations/down/0272_demo_leads.sql"), "utf8");
    assert.match(down, /drop table if exists demo_lead;/);
  });
});

async function txRows<T>(tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }, text: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query(text, params)).rows as T[];
}

describe("demo lead in the CRM", () => {
  let q: Q;
  let db: { transaction<T>(fn: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<T>): Promise<T> };
  const now = new Date("2026-12-08T20:04:00Z");
  let ipSeq = 10;

  async function signUp(opts: { email: string; name: string; wantsContact?: boolean; message?: string; owners?: string[]; txq?: Q }) {
    const sent: string[] = [];
    const started = await beginIndustryDemo(
      {
        q,
        now,
        ip: `203.0.113.${ipSeq++}`,
        linkBase: "https://crok.us.com",
        hashPassword: async () => "hashed-password",
        sendMail: async (_to, _subject, text) => {
          sent.push(text);
        },
      },
      {
        industryId: "industrial-controls",
        name: opts.name,
        email: opts.email,
        password: "correct-horse-battery",
        confirmPassword: "correct-horse-battery",
        wantsContact: opts.wantsContact,
        message: opts.message,
      },
    );
    assert.equal(started.ok, true, JSON.stringify(started));
    return /token=([A-Za-z0-9_-]+)/.exec(sent[0] ?? "")?.[1] ?? "";
  }

  /** Confirm inside a real transaction, the way the server does. */
  async function confirm(token: string, wrap?: (tq: Q) => Q): Promise<boolean> {
    return db.transaction(async (tx) => {
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return confirmIndustryDemo(wrap ? wrap(tq) : tq, token, now, { owners: [OWNER] });
    });
  }

  const rows = <T>(text: string, params: unknown[] = []) => q<T>(text, params);

  /** What the server does: one transaction with the install scope on. `role` runs it as the app login. */
  const run =
    (role?: string) =>
    <T>(fn: (tq: Q) => Promise<T>): Promise<T> =>
      db.transaction(async (tx) => {
        if (role) await tx.query(`set local role ${role}`);
        await tx.query(`select set_config('crok.install_scope', 'on', true)`);
        return fn(async (text, params = []) => (await tx.query(text, params)).rows as never);
      });

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    db = pg;
    q = async <T>(text: string, params: unknown[] = []) => (await pg.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      try {
        await pg.exec(readFileSync(join(dir, name), "utf8"));
      } catch (err) {
        throw new Error(`${name}: ${err instanceof Error ? err.message : err}`);
      }
    }
    await pg.exec(readFileSync(join(dir, "auth/0001_auth.sql"), "utf8"));
    await q(`insert into company (id, name, shop_id) values (1, 'CROK', $1) on conflict (id) do update set shop_id = excluded.shop_id`, [LEADS_SHOP]);
  });

  it("adds a confirmed signup to the owner's shop as a Demo lead, with every field", async () => {
    const token = await signUp({ email: "ada.north@mail.example", name: "Ada North", wantsContact: true, message: "  Need 3 sites.\n<b>Call</b> me  " });
    // Nothing exists until the email is confirmed.
    assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_lead`))[0]?.n, 0);
    assert.equal(await confirm(token), true);

    const leads = await rows<{ id: string; shop_id: string; email: string; wants_contact: boolean; message: string; opportunity_id: string; account_id: string }>(
      `select * from demo_lead where email = 'ada.north@mail.example'`,
    );
    assert.equal(leads.length, 1);
    assert.equal(leads[0]!.shop_id, LEADS_SHOP);
    assert.equal(leads[0]!.wants_contact, true);
    assert.equal(leads[0]!.message, "Need 3 sites.\n<b>Call</b> me");

    const opp = (
      await rows<{ name: string; stage: string; source: string; is_demo: boolean; shop_id: string; owner_user_id: string }>(
        `select name, stage, source, is_demo, shop_id, owner_user_id from crm_opportunities where id = $1`,
        [leads[0]!.opportunity_id],
      )
    )[0]!;
    assert.equal(opp.stage, "lead");
    assert.equal(opp.source, DEMO_LEAD_SOURCE);
    assert.equal(opp.source, "Demo");
    assert.equal(opp.shop_id, LEADS_SHOP);
    assert.equal(opp.is_demo, false, "a real lead, so Remove demo data never touches it");
    assert.match(opp.name, /Demo signup: /);
    const account = (await rows<{ name: string; kind: string; industry: string; shop_id: string; is_demo: boolean }>(`select * from crm_accounts where id = $1`, [leads[0]!.account_id]))[0]!;
    assert.deepEqual([account.name, account.kind, account.shop_id, account.is_demo], ["Ada North", "prospect", LEADS_SHOP, false]);
    assert.ok(account.industry.length > 0);
    const contact = (await rows<{ name: string; email: string }>(`select name, email from crm_contacts where account_id = $1`, [leads[0]!.account_id]))[0]!;
    assert.deepEqual([contact.name, contact.email], ["Ada North", "ada.north@mail.example"]);
    const note = (await rows<{ kind: string; body: string }>(`select kind, body from crm_activities where opportunity_id = $1`, [leads[0]!.opportunity_id]))[0]!;
    assert.equal(note.kind, "note");
    assert.match(note.body, /Signed up: Dec 8, 2026, 3:04 PM ET/);
    assert.match(note.body, /Email confirmed: yes/);
    assert.match(note.body, /Asked to be contacted: yes/);
    assert.match(note.body, /Need 3 sites\.\n<b>Call<\/b> me/, "stored as typed; every screen renders it as text");
  });

  it("adds nothing twice: a second click on the link and a direct retry reuse the lead", async () => {
    const token = await signUp({ email: "retry.person@mail.example", name: "Rae Tryagain" });
    assert.equal(await confirm(token), true);
    assert.equal(await confirm(token), true);
    assert.equal(await confirm(token), true);
    const one = await rows<{ n: number }>(`select count(*)::int as n from demo_lead where email = 'retry.person@mail.example'`);
    assert.equal(one[0]?.n, 1);
    const opps = await rows<{ n: number }>(
      `select count(*)::int as n from crm_opportunities o join crm_accounts a on a.id = o.account_id where a.name = 'Rae Tryagain'`,
    );
    assert.equal(opps[0]?.n, 1);
    const lead = (await rows<{ signup_id: string; name: string; industry_id: string; signed_up_at: Date; verified_at: Date }>(`select * from demo_lead where email = 'retry.person@mail.example'`))[0]!;
    const again = await recordDemoLead(
      q,
      { signupId: Number(lead.signup_id), email: "retry.person@mail.example", name: lead.name, industryId: lead.industry_id, wantsContact: false, message: "", signedUpAt: lead.signed_up_at, verifiedAt: lead.verified_at },
      [OWNER],
    );
    assert.equal(again?.created, false);
    const contacts = await rows<{ n: number }>(`select count(*)::int as n from crm_contacts where email = 'retry.person@mail.example'`);
    assert.equal(contacts[0]?.n, 1);
  });

  it("keeps the demo working when the CRM write fails, and rolls the lead back", async () => {
    const token = await signUp({ email: "keep.going@mail.example", name: "Kai Keepgoing" });
    const broke = (tq: Q): Q => async (text, params) => {
      if (/insert into crm_opportunities/i.test(text)) throw new Error("simulated CRM failure");
      return tq(text, params);
    };
    const quiet = console.error;
    console.error = () => undefined;
    let ok = false;
    try {
      ok = await confirm(token, broke);
    } finally {
      console.error = quiet;
    }
    assert.equal(ok, true, "the prospect's demo still opens");
    const shop = await rows<{ n: number }>(`select count(*)::int as n from demo_company where lower(owner_email) = 'keep.going@mail.example'`);
    assert.equal(shop[0]?.n, 1);
    const none = await rows<{ n: number }>(`select count(*)::int as n from demo_lead where email = 'keep.going@mail.example'`);
    assert.equal(none[0]?.n, 0, "no half-made lead");
    const stray = await rows<{ n: number }>(`select count(*)::int as n from crm_accounts where name = 'Kai Keepgoing'`);
    assert.equal(stray[0]?.n, 0);
    // The next click on the link fills the gap.
    assert.equal(await confirm(token), true);
    const filled = await rows<{ n: number }>(`select count(*)::int as n from demo_lead where email = 'keep.going@mail.example'`);
    assert.equal(filled[0]?.n, 1);
  });

  it("reuses the CRM account for the same person's next signup", async () => {
    const lead = (await rows<{ account_id: string; signup_id: string }>(`select account_id, signup_id from demo_lead where email = 'ada.north@mail.example'`))[0]!;
    const next = await recordDemoLead(
      q,
      { signupId: Number(lead.signup_id) + 1000, email: "ada.north@mail.example", name: "Ada North", industryId: "industrial-controls", wantsContact: false, message: "", signedUpAt: now, verifiedAt: now },
      [OWNER],
    );
    assert.equal(next?.created, true);
    const accounts = await rows<{ n: number }>(`select count(*)::int as n from crm_accounts where shop_id = $1 and name = 'Ada North'`, [LEADS_SHOP]);
    assert.equal(accounts[0]?.n, 1);
    const opps = await rows<{ n: number }>(`select count(*)::int as n from crm_opportunities where account_id = $1`, [lead.account_id]);
    assert.equal(opps[0]?.n, 2);
    const contacts = await rows<{ n: number }>(`select count(*)::int as n from crm_contacts where account_id = $1`, [lead.account_id]);
    assert.equal(contacts[0]?.n, 1);
  });

  it("survives the demo wipe: the demo copy and its signup rows go, the lead stays", async () => {
    const token = await signUp({ email: "wipe.me@mail.example", name: "Wes Wipeme", wantsContact: true, message: "Keep this note" });
    assert.equal(await confirm(token), true);
    const demo = (await rows<{ shop_id: string; owner_user_id: string }>(`select shop_id, owner_user_id from demo_company where lower(owner_email) = 'wipe.me@mail.example'`))[0]!;
    assert.equal(demo.shop_id, demoShopId("industrial-controls", demo.owner_user_id));
    await q(`insert into crm_accounts (shop_id, name, created_by) values ('real-shop', 'Real account', 'x')`);

    const before = {
      leads: (await rows<{ n: number }>(`select count(*)::int as n from demo_lead`))[0]!.n,
      accounts: (await rows<{ n: number }>(`select count(*)::int as n from crm_accounts where shop_id = $1`, [LEADS_SHOP]))[0]!.n,
      opps: (await rows<{ n: number }>(`select count(*)::int as n from crm_opportunities where shop_id = $1`, [LEADS_SHOP]))[0]!.n,
      notes: (await rows<{ n: number }>(`select count(*)::int as n from crm_activities where shop_id = $1`, [LEADS_SHOP]))[0]!.n,
    };
    assert.ok(before.leads >= 1 && before.opps >= 1);

    await q(`update demo_company set expires_at = '2026-11-01T00:00:00Z' where shop_id = $1`, [demo.shop_id]);
    const later = new Date("2026-12-30T15:00:00Z");
    const result = await db.transaction(async (tx) => {
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return wipeExpiredIndustryDemos(tq, later);
    });
    assert.ok(result.wiped.includes(demo.shop_id));

    // The demo is gone: its company row and its signup rows.
    assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_company where shop_id = $1`, [demo.shop_id]))[0]!.n, 0);
    assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_signup where lower(email) = 'wipe.me@mail.example'`))[0]!.n, 0);
    // The lead is untouched.
    const after = {
      leads: (await rows<{ n: number }>(`select count(*)::int as n from demo_lead`))[0]!.n,
      accounts: (await rows<{ n: number }>(`select count(*)::int as n from crm_accounts where shop_id = $1`, [LEADS_SHOP]))[0]!.n,
      opps: (await rows<{ n: number }>(`select count(*)::int as n from crm_opportunities where shop_id = $1`, [LEADS_SHOP]))[0]!.n,
      notes: (await rows<{ n: number }>(`select count(*)::int as n from crm_activities where shop_id = $1`, [LEADS_SHOP]))[0]!.n,
    };
    assert.deepEqual(after, before);
    const kept = (await rows<{ message: string; wants_contact: boolean; email: string }>(`select message, wants_contact, email from demo_lead where email = 'wipe.me@mail.example'`))[0]!;
    assert.deepEqual([kept.message, kept.wants_contact], ["Keep this note", true]);
    assert.equal((await rows<{ n: number }>(`select count(*)::int as n from crm_accounts where shop_id = 'real-shop'`))[0]!.n, 1);
    // Running the wipe again changes nothing either.
    await db.transaction(async (tx) => {
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      return wipeExpiredIndustryDemos(tq, later);
    });
    assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_lead where email = 'wipe.me@mail.example'`))[0]!.n, 1);
  });

  it("never files a lead into a demo company's private shop", async () => {
    const demo = (await rows<{ shop_id: string }>(`select shop_id from demo_company limit 1`))[0];
    await q(`insert into demo_lead_settings (id, shop_id) values (true, '') on conflict (id) do update set shop_id = ''`);
    assert.equal(await leadsShopId(q, [OWNER]), LEADS_SHOP);
    if (demo) {
      await q(`update demo_lead_settings set shop_id = $1`, [demo.shop_id]);
      assert.equal(await leadsShopId(q, [OWNER]), null);
    }
    await q(`update demo_lead_settings set shop_id = 'not-a-company'`);
    assert.equal(await leadsShopId(q, [OWNER]), null);
    await q(`update demo_lead_settings set shop_id = ''`);
  });

  it("lets only the software owner choose the shop and the alert address", async () => {
    const hidden = await readLeadSettingsView(q, [OWNER], false);
    assert.deepEqual([hidden.canManage, hidden.shops.length, hidden.effectiveAlertEmail], [false, 0, null]);
    await assert.rejects(() => saveLeadSettings(q, { shopId: "", alertEmail: "x@y.example", by: "u1", canManage: false }), /Only the software owner/);
    await assert.rejects(() => saveLeadSettings(q, { shopId: "nope", alertEmail: "", by: "u1", canManage: true }), /company shops/);
    await assert.rejects(() => saveLeadSettings(q, { shopId: "", alertEmail: "bad", by: "u1", canManage: true }), /does not look right/);
    await saveLeadSettings(q, { shopId: LEADS_SHOP, alertEmail: " Sales@Crok.Example ", by: "u1", canManage: true });
    const view = await readLeadSettingsView(q, [OWNER], true);
    assert.equal(view.shopId, LEADS_SHOP);
    assert.equal(view.alertEmail, "sales@crok.example");
    assert.equal(view.effectiveAlertEmail, "sales@crok.example");
    assert.equal(view.effectiveShopId, LEADS_SHOP);
    assert.ok(view.shops.some((shop) => shop.shopId === LEADS_SHOP));
    await saveLeadSettings(q, { shopId: "", alertEmail: "", by: "u1", canManage: true });
    assert.equal((await readLeadSettingsView(q, [OWNER], true)).effectiveAlertEmail, OWNER);
  });

  it("emails the owner once per lead, never the prospect, and keeps trying after a failure", async () => {
    await q(`update demo_lead set alerted_at = now() where alerted_at is null`);
    const token = await signUp({ email: "mail.test@mail.example", name: "Mia Mailtest", wantsContact: true, message: "Hello from the form" });
    assert.equal(await confirm(token), true);
    const lead = (await rows<{ opportunity_id: string }>(`select opportunity_id from demo_lead where email = 'mail.test@mail.example'`))[0]!;

    const sent: { to: string; subject: string; text: string }[] = [];
    const base = { run: run(), now, linkBase: "https://crok.us.com", owners: [OWNER] };
    let fail = true;
    const quiet = console.error;
    console.error = () => undefined;
    try {
      const failed = await sendDemoLeadAlerts({
        ...base,
        sendMail: async () => {
          if (fail) throw new Error("smtp down");
        },
      });
      assert.equal(failed, 0, "a mail failure is swallowed");
      assert.equal((await rows<{ alerted_at: Date | null }>(`select alerted_at from demo_lead where email = 'mail.test@mail.example'`))[0]!.alerted_at, null);
      fail = false;
      const first = await sendDemoLeadAlerts({ ...base, sendMail: async (to, subject, text) => void sent.push({ to, subject, text }) });
      assert.equal(first, 1);
      const second = await sendDemoLeadAlerts({ ...base, sendMail: async (to, subject, text) => void sent.push({ to, subject, text }) });
      assert.equal(second, 0, "one mail per lead");
    } finally {
      console.error = quiet;
    }
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, OWNER);
    assert.notEqual(sent[0]!.to, "mail.test@mail.example");
    assert.match(sent[0]!.subject, /Mia Mailtest/);
    assert.match(sent[0]!.text, /Email: mail\.test@mail\.example/);
    assert.match(sent[0]!.text, /Hello from the form/);
    assert.match(sent[0]!.text, /Asked to be contacted: yes/);
    assert.ok(sent[0]!.text.includes(`https://crok.us.com/crm?opp=${lead.opportunity_id}`));
  });

  it("sends nothing and breaks nothing when no address or site link is known", async () => {
    const token = await signUp({ email: "no.alert@mail.example", name: "Nora Noalert" });
    assert.equal(await confirm(token), true);
    const calls: string[] = [];
    const sender = async (to: string) => void calls.push(to);
    assert.equal(await sendDemoLeadAlerts({ run: run(), now, linkBase: "https://crok.us.com", owners: [], sendMail: sender }), 0);
    assert.equal(await sendDemoLeadAlerts({ run: run(), now, linkBase: "", owners: [OWNER], sendMail: sender }), 0);
    assert.deepEqual(calls, []);
    assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_lead where email = 'no.alert@mail.example' and alerted_at is null`))[0]!.n, 1);
  });

  it("opens the demo and adds no lead when there is no leads shop", async () => {
    await q(`update company set shop_id = ''`);
    try {
      const token = await signUp({ email: "no.shop@mail.example", name: "Nico Noshop" });
      assert.equal(await confirm(token), true);
      assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_lead where email = 'no.shop@mail.example'`))[0]!.n, 0);
      assert.equal((await rows<{ n: number }>(`select count(*)::int as n from demo_company where lower(owner_email) = 'no.shop@mail.example'`))[0]!.n, 1);
    } finally {
      await q(`update company set shop_id = $1`, [LEADS_SHOP]);
    }
  });

  it("refuses a message over 1000 characters before any row is written", async () => {
    let called = false;
    const result = await beginIndustryDemo(
      {
        q: async () => {
          called = true;
          return [];
        },
        now,
        ip: "203.0.113.200",
        linkBase: "https://crok.us.com",
        hashPassword: async () => "x",
        sendMail: async () => undefined,
      },
      {
        industryId: "industrial-controls",
        name: "Long Winded",
        email: "long.winded@mail.example",
        password: "correct-horse-battery",
        confirmPassword: "correct-horse-battery",
        message: "y".repeat(1001),
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /1000 characters/);
    assert.equal(called, false);
  });

  it("works as the app login under forced row security, and a shop transaction without the scope sees nothing", async () => {
    const role = await rows<{ rolsuper: boolean; rolbypassrls: boolean }>(`select rolsuper, rolbypassrls from pg_roles where rolname = 'crok_app'`);
    assert.deepEqual([role[0]?.rolsuper, role[0]?.rolbypassrls], [false, false]);
    const forced = await rows<{ relname: string; relforcerowsecurity: boolean; relrowsecurity: boolean }>(
      `select relname, relforcerowsecurity, relrowsecurity from pg_class where relname in ('demo_lead', 'demo_lead_settings') order by relname`,
    );
    assert.deepEqual(forced.map((r) => [r.relname, r.relrowsecurity, r.relforcerowsecurity]), [
      ["demo_lead", true, true],
      ["demo_lead_settings", true, true],
    ]);
    await q(`grant select, insert, update, delete on all tables in schema public to crok_app`);
    await q(`grant usage, select, update on all sequences in schema public to crok_app`);

    // No scope: nothing visible, and a write is refused.
    await db.transaction(async (tx) => {
      await tx.query(`set local role crok_app`);
      const seen = await txRows<{ n: number }>(tx, `select count(*)::int as n from demo_lead`);
      assert.equal(seen[0]?.n, 0);
      await tx.query(`savepoint s1`);
      await assert.rejects(
        () => tx.query(`insert into demo_lead_settings (id, shop_id) values (true, 'x') on conflict (id) do nothing`),
        /row-level security/,
      );
      await tx.query(`rollback to savepoint s1`);
      await tx.query(`select set_config('crok.shop_id', 'some-other-shop', true)`);
      const other = await txRows<{ n: number }>(tx, `select count(*)::int as n from demo_lead`);
      assert.equal(other[0]?.n, 0, "another shop cannot read the leads");
      await tx.query(`select set_config('crok.shop_id', $1, true)`, [LEADS_SHOP]);
      const own = await txRows<{ n: number }>(tx, `select count(*)::int as n from demo_lead`);
      assert.ok((own[0]?.n ?? 0) > 0, "the leads shop reads its own leads");
    });

    // The confirmation step and the alert, as the app login.
    const app = (fn: (tq: Q) => Promise<unknown>) =>
      db.transaction(async (tx) => {
        await tx.query(`set local role crok_app`);
        return fn(async (text, params = []) => (await tx.query(text, params)).rows as never);
      });
    const made = (await app((tq) =>
      recordDemoLead(
        tq,
        { signupId: 987654, email: "app.role@mail.example", name: "Ari Approle", industryId: "industrial-controls", wantsContact: false, message: "", signedUpAt: now, verifiedAt: now },
        [OWNER],
      ),
    )) as { created: boolean } | null;
    assert.equal(made?.created, true);
    const sent: string[] = [];
    const count = await sendDemoLeadAlerts({
      run: run("crok_app"),
      now,
      linkBase: "https://crok.us.com",
      owners: [OWNER],
      sendMail: async (to) => void sent.push(to),
    });
    assert.ok(count >= 1);
    assert.equal(sent.every((to) => to === OWNER), true);
    await app(async (tq) => {
      await tq(`select set_config('crok.install_scope', 'on', true)`);
      await saveLeadSettings(tq, { shopId: "", alertEmail: "", by: "u1", canManage: true });
      const view = await readLeadSettingsView(tq, [OWNER], true);
      assert.equal(view.effectiveShopId, LEADS_SHOP);
    });
    // The scope is put back after the confirmation step: it does not leak into the caller's transaction.
    await db.transaction(async (tx) => {
      await tx.query(`set local role crok_app`);
      const tq: Q = async (text, params = []) => (await tx.query(text, params)).rows as never;
      await recordDemoLead(
        tq,
        { signupId: 987655, email: "app.role2@mail.example", name: "Ari Approle2", industryId: "industrial-controls", wantsContact: false, message: "", signedUpAt: now, verifiedAt: now },
        [OWNER],
      );
      const left = await txRows<{ v: string | null }>(tx, `select current_setting('crok.install_scope', true) as v`);
      assert.ok(!left[0]?.v, "install scope is off again");
    });
  });

  it("applies the down file and the migration again without error", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) await pg.exec(readFileSync(join(dir, name), "utf8"));
    await pg.exec(readFileSync(join(dir, "down/0272_demo_leads.sql"), "utf8"));
    await pg.exec(readFileSync(join(dir, "down/0272_demo_leads.sql"), "utf8"));
    const gone = await pg.query<{ n: number }>(
      `select count(*)::int as n from information_schema.tables where table_name in ('demo_lead', 'demo_lead_settings')`,
    );
    assert.equal(gone.rows[0]?.n, 0);
    const cols = await pg.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns where table_name = 'demo_signup' and column_name in ('message', 'wants_contact')`,
    );
    assert.equal(cols.rows[0]?.n, 0);
    await pg.exec(readFileSync(join(dir, "0272_demo_leads.sql"), "utf8"));
    await pg.exec(readFileSync(join(dir, "0272_demo_leads.sql"), "utf8"));
    await pg.close();
  });
});
