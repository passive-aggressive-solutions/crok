import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Q } from "./auth/mfa-methods-core.ts";
import {
  canImportOutlookPeople,
  commitOutlookBatch,
  planOutlookImport,
  stageOutlookBatch,
  undoOutlookBatch,
  workPatch,
  type ExistingPerson,
} from "./outlook-people-import-core.ts";
import { parseOutlookContacts, type WorkContact } from "./outlook-contacts.ts";

const HOME = "9 Home Lane";
const OTHER = "4 Other Road";
const HOME_PHONE = "555-0148";

const CSV = [
  "First Name,Last Name,E-mail Address,Business Phone,Mobile Phone,Job Title,Department,Company,Business Street,Business City,Business State,Business Postal Code,Business Country/Region,Home Street,Home City,Home Phone,Other Street",
  `Riley,Quinn,Riley@Example.test,555-0100,555-0199,Estimator,Field,Sample Electric,100 Work Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,${HOME_PHONE},${OTHER}`,
  `Jordan,Blake,jordan@example.test,555-0110,,Lead,Office,Sample Electric,100 Homewood Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,${HOME_PHONE},${OTHER}`,
  `Riley,Quinn,riley@example.test,555-0100,,Estimator,Field,Sample Electric,100 Work Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,${HOME_PHONE},${OTHER}`,
  `Casey,Ortiz,,555-0120,,Buyer,Office,Sample Electric,200 Work Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,${HOME_PHONE},${OTHER}`,
  `Avery,Chen,other@example.test,555-0170,,Clerk,Office,Sample Electric,300 Work Plaza,Louisville,KY,40202,USA,${HOME},Shelbyville,${HOME_PHONE},${OTHER}`,
].join("\n");

function person(partial: Partial<ExistingPerson> & Pick<ExistingPerson, "id" | "name">): ExistingPerson {
  return {
    email: "",
    userId: null,
    phone: "",
    title: "",
    department: "",
    street: "",
    city: "",
    state: "",
    postal: "",
    country: "",
    ...partial,
  };
}

describe("Outlook people plan", () => {
  const existing = [
    person({ id: 7, name: "Jordan Blake", email: "jordan@example.test", title: "Lead", phone: "" }),
    person({ id: 8, name: "Casey Ortiz", email: "", phone: "" }),
    person({ id: 9, name: "Avery Chen", email: "avery@example.test", phone: "555-0101", title: "Clerk", street: "1 Old Road" }),
  ];

  it("dedupes by email, then exact name, and fills blanks unless overwrite is on", () => {
    const contacts = parseOutlookContacts(CSV).people;
    const plan = planOutlookImport(existing, contacts, false);
    const byName = new Map(plan.map((row) => [row.contact.name, row]));
    assert.equal(plan.some((row) => row.contact.name === "Riley Quinn" && row.action === "add"), true);
    assert.equal(plan.filter((row) => row.contact.email === "riley@example.test" && row.action === "skip").length, 1);
    assert.equal(plan.find((row) => row.note === "Duplicate in this file")?.locked, true);
    const jordan = byName.get("Jordan Blake");
    assert.equal(jordan?.action, "update");
    assert.equal(jordan?.matchId, 7);
    const patch = workPatch(existing[0]!, jordan!.contact, false);
    assert.equal(patch?.phone, "555-0110");
    assert.equal(patch?.street, "100 Homewood Plaza");
    assert.equal(patch?.title, "Lead");
    const replaced = workPatch(existing[0]!, { ...jordan!.contact, title: "Supervisor" }, true);
    assert.equal(replaced?.title, "Supervisor");
    assert.equal(byName.get("Casey Ortiz")?.action, "update");
    assert.equal(byName.get("Casey Ortiz")?.matchId, 8);
    assert.equal(byName.get("Avery Chen")?.action, "add");
    assert.equal(byName.get("Avery Chen")?.matchId, null);
    const kept = workPatch(existing[2]!, byName.get("Avery Chen")!.contact, false);
    assert.equal(kept?.street, "1 Old Road");
    assert.equal(kept?.phone, "555-0101");
    assert.equal(kept?.city, "Louisville");
    const forced = workPatch(existing[2]!, byName.get("Avery Chen")!.contact, true);
    assert.equal(forced?.street, "300 Work Plaza");
    assert.equal(forced?.phone, "555-0170");
  });

  it("does not match a different email just because the name matches", () => {
    const incoming: WorkContact = {
      name: "Avery Chen",
      email: "other@example.test",
      phone: "",
      title: "",
      department: "",
      company: "",
      street: "",
      city: "",
      state: "",
      postal: "",
      country: "",
    };
    const plan = planOutlookImport(existing, [incoming], true);
    assert.equal(plan[0]?.action, "add");
    assert.equal(plan[0]?.matchId, null);
  });

  it("allows an owner or admin and refuses anyone else", () => {
    assert.equal(canImportOutlookPeople({ isOwner: true, role: "viewer" }), true);
    assert.equal(canImportOutlookPeople({ isOwner: false, role: "admin" }), true);
    assert.equal(canImportOutlookPeople({ isOwner: false, role: "Owner" }), true);
    assert.equal(canImportOutlookPeople({ isOwner: false, role: "estimator" }), false);
    assert.equal(canImportOutlookPeople({ isOwner: false, role: "developer" }), false);
  });
});

describe("Outlook people commit", () => {
  it("stages only the work contact, commits, and undoes", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create unique index employees_shop_user_idx on employees (shop_id, user_id) where user_id is not null;
      create table employee_records (
        employee_id int primary key,
        phone text not null default '',
        title text not null default '',
        department text not null default '',
        address text not null default '',
        city text not null default '',
        state text not null default '',
        postal text not null default ''
      );
      create table employee_access (employee_id int, module_id text, access text);
      create table employee_groups (employee_id int, group_slug text);
      create table "user" (id text primary key, email text);
    `);
    const migration = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0263_outlook_people_work.sql"), "utf8");
    await db.exec("begin");
    await db.exec(migration);
    await db.exec("commit");
    await db.exec(`select set_config('crok.shop_id', 'shop', false), set_config('crok.user_id', 'ada', false)`);
    const columns = (
      await db.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name in ('people_import_rows', 'people_import_batches', 'people_import_log', 'employee_records')`,
      )
    ).rows.map((row) => row.column_name);
    assert.equal(columns.includes("country"), true);
    assert.equal(columns.includes("work_street"), true);
    assert.equal(columns.some((name) => /home|personal|private/.test(name)), false);
    await db.exec(`insert into "user" (id, email) values ('u-riley', 'riley@example.test'), ('u-taken', 'taken@example.test')`);
    await db.exec(`insert into employees (shop_id, user_id, name, email, role) values ('shop', 'u-taken', 'Taken Person', 'taken@example.test', 'viewer')`);
    await db.exec(
      `insert into employees (shop_id, name, email, role) values ('shop', 'Jordan Blake', 'jordan@example.test', 'estimator') returning id`,
    );
    const jordan = (await db.query<{ id: number }>(`select id from employees where name = 'Jordan Blake'`)).rows[0]!;
    await db.exec(`insert into employee_records (employee_id, title) values (${jordan.id}, 'Lead')`);

    const q: Q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    const staged = await stageOutlookBatch(q, "shop", "ada", CSV);
    const dump = JSON.stringify(
      (
        await db.query(
          `select r.name, r.email, r.phone, r.title, r.department, r.company, r.work_street, r.work_city, r.work_state, r.work_postal, r.work_country, r.note, r.prior::text as prior, l.detail
             from people_import_rows r
             left join people_import_log l on l.batch_id = r.batch_id`,
        )
      ).rows,
    );
    assert.equal(dump.includes(HOME), false);
    assert.equal(dump.includes(OTHER), false);
    assert.equal(dump.includes(HOME_PHONE), false);
    assert.match(dump, /100 Work Plaza/);
    assert.match(dump, /100 Homewood Plaza/);
    assert.equal(staged.rows.some((row) => row.action === "add" && row.name === "Riley Quinn"), true);

    const committed = await commitOutlookBatch(
      q,
      "shop",
      "ada",
      staged.batchId,
      false,
      staged.rows.map((row) => ({ rowNo: row.rowNo, action: row.action })),
    );
    assert.equal(committed.added >= 2, true);
    assert.equal(committed.updated >= 1, true);
    const riley = (
      await db.query<{ role: string; active: boolean; user_id: string | null; phone: string; address: string }>(
        `select e.role, e.active, e.user_id, r.phone, r.address
           from employees e
           join employee_records r on r.employee_id = e.id
          where e.shop_id = 'shop' and e.email = 'riley@example.test'`,
      )
    ).rows[0];
    assert.equal(riley?.role, "viewer");
    assert.equal(riley?.active, true);
    assert.equal(riley?.user_id, "u-riley");
    assert.equal(riley?.phone, "555-0100, 555-0199");
    assert.equal(riley?.address, "100 Work Plaza");
    const jordanAfter = (
      await db.query<{ phone: string; title: string; address: string }>(
        `select phone, title, address from employee_records where employee_id = $1`,
        [jordan.id],
      )
    ).rows[0];
    assert.equal(jordanAfter?.phone, "555-0110");
    assert.equal(jordanAfter?.title, "Lead");
    assert.equal(jordanAfter?.address, "100 Homewood Plaza");
    const stored = JSON.stringify((await db.query(`select address, phone, city from employee_records`)).rows);
    assert.equal(stored.includes(HOME), false);
    assert.equal(stored.includes(HOME_PHONE), false);

    const undone = await db.transaction(async (tx) => {
      const tq: Q = async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows;
      return undoOutlookBatch(tq, "shop", "ada", staged.batchId);
    });
    assert.equal(undone.removed >= 1, true);
    assert.equal(undone.restored >= 1, true);
    const rileyGone = (await db.query<{ n: number }>(`select count(*)::int as n from employees where email = 'riley@example.test'`)).rows[0];
    assert.equal(rileyGone?.n, 0);
    const jordanBack = (await db.query<{ phone: string; title: string; address: string }>(`select phone, title, address from employee_records where employee_id = $1`, [jordan.id])).rows[0];
    assert.equal(jordanBack?.title, "Lead");
    assert.equal(jordanBack?.phone, "");
    assert.equal(jordanBack?.address, "");
  });
});
