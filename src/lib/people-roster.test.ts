/**
 * People roster: the invite uses employees.id on the current shop, and a name
 * edit writes that same row. The shop_id check stays strict.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import {
  EMPLOYEE_FOR_INVITE_SQL,
  EMPLOYEE_UPDATE_SQL,
  employeeForInvite,
  employeeNameSave,
  inviteEmployeeId,
  inviteSentText,
  updateEmployeeInShop,
  type QueryRows,
} from "./people-roster.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function fn(src: string, name: string): string {
  const start = src.indexOf(`function ${name}`);
  assert.ok(start >= 0, name);
  const next = src.indexOf("\nfunction ", start + 1);
  return src.slice(start, next < 0 ? undefined : next);
}

describe("invite id is the employee on this shop", () => {
  it("accepts only a positive employees.id", () => {
    assert.equal(inviteEmployeeId(42), 42);
    assert.equal(inviteEmployeeId(0), null);
    assert.equal(inviteEmployeeId(-3), null);
    assert.equal(inviteEmployeeId(1.5), null);
    assert.equal(inviteEmployeeId("42"), null);
    assert.equal(inviteEmployeeId(null), null);
    assert.equal(inviteEmployeeId(undefined), null);
  });

  it("the invite handler passes the current shop, not the signed-in user id", () => {
    const src = read("src/lib/auth/invite.ts");
    const start = src.indexOf("export const issueEmployeeInvite");
    const body = src.slice(start, src.indexOf("export const checkInviteLink"));
    assert.match(body, /crokpitMiddleware/);
    assert.match(body, /shopIdFor\(context\.userId\)/);
    assert.match(body, /createEmployeeInvite\(shopId, context\.userId, data\.employeeId/);
    assert.doesNotMatch(body, /createEmployeeInvite\(\s*context\.userId/);
    const server = read("src/lib/auth/invite.server.ts");
    assert.match(server, /employeeForInvite\(/);
    assert.match(server, /if \(!emp\) throw new Error\("Employee not in this shop\."\)/);
    assert.match(EMPLOYEE_FOR_INVITE_SQL, /id = \$1 and shop_id = \$2/);
    const issue = server.slice(
      server.indexOf("export async function createEmployeeInvite"),
      server.indexOf("async function ipLimited"),
    );
    const issueRefusal = issue.indexOf("refuseProtectedShopEmail");
    const issueLink = issue.indexOf("issueInvite(");
    assert.ok(issue.indexOf("refreshOwners") >= 0 && issue.indexOf("refreshOwners") < issueRefusal);
    assert.ok(issueRefusal >= 0 && issueRefusal < issueLink);
    const accept = server.slice(server.indexOf("export async function acceptInvite"));
    const acceptRefusal = accept.indexOf("refuseProtectedShopEmail");
    assert.ok(acceptRefusal >= 0 && acceptRefusal < accept.indexOf("consumeInvite"));
    assert.ok(acceptRefusal < accept.indexOf("set user_id"));
  });

  it("the roster sends employees.id, or Add as employee when there is no row", () => {
    const ui = read("src/components/shop-access.tsx");
    const invite = fn(ui, "PersonInvite");
    assert.match(invite, /inviteEmployeeId\(emp\.id\)/);
    assert.match(invite, /<InviteLink employeeId=\{employeeId\}/);
    assert.match(invite, /<AddAsEmployee/);
    assert.doesNotMatch(invite, /emp\.userId/);
    const add = fn(ui, "AddAsEmployee");
    assert.match(add, /upsertEmployee\(\{/);
    assert.match(add, /Add as employee/);
    assert.doesNotMatch(add, /\bid:/);
    const link = fn(ui, "InviteLink");
    assert.match(link, /issueEmployeeInvite\(\{ data: \{ employeeId \} \}\)/);
    assert.match(link, /inviteSentText\(r\.email\)/);
    assert.match(link, /data-testid="invite-sent"/);
    assert.match(link, /data-testid="invite-link"/);
    assert.match(link, /data-testid="invite-error"/);
    assert.match(link, /send\.error instanceof Error \? send\.error\.message/);
    assert.equal(inviteSentText("pat.sample@example.com"), "Invite sent to pat.sample@example.com");
  });
});

describe("name edit uses the employee update for this shop", () => {
  it("builds the update from employees.id and the typed name", () => {
    assert.deepEqual(
      employeeNameSave(
        { id: 42, name: "Pat Sample", email: "pat.sample@example.com", role: "chief_estimator", active: true },
        "  Pat Sample  ",
      ),
      {
        id: 42,
        name: "Pat Sample",
        email: "pat.sample@example.com",
        role: "chief_estimator",
        active: true,
      },
    );
    assert.throws(
      () => employeeNameSave({ id: 0, name: "Ada", email: "a@b.co", role: "estimator", active: true }, "Ada"),
      /Add this person to the shop/,
    );
    assert.throws(
      () => employeeNameSave({ id: 7, name: "Ada", email: "a@b.co", role: "estimator", active: true }, "   "),
      /Name is required/,
    );
  });

  it("the row saves through upsertEmployee, which still checks shop_id", () => {
    const ui = read("src/components/shop-access.tsx");
    const name = fn(ui, "PersonName");
    assert.match(name, /mode: "text"/);
    assert.match(name, /upsertEmployee\(\{ data: employeeNameSave\(emp, next\) \}\)/);
    assert.match(name, /<Input/);
    assert.doesNotMatch(name, /className="[^"]*\bh-8\b/);
    assert.doesNotMatch(name, /className="[^"]*\bh-9\b/);
    const access = read("src/lib/access.ts");
    const start = access.indexOf("export const upsertEmployee");
    const body = access.slice(start, access.indexOf("export const setEmployeeActive"));
    assert.match(body, /assertCrok\(context\.userId\)/);
    assert.match(body, /crokpitMiddleware/);
    assert.match(body, /updateEmployeeInShop\(/);
    assert.match(body, /shopId: await shopIdFor\(context\.userId\)|const shopId = await shopIdFor\(context\.userId\)/);
    assert.match(body, /insert into employees \(shop_id, name, email, role, active\)/);
    assert.match(body, /\$\{await shopIdFor\(context\.userId\)\}/);
    assert.match(EMPLOYEE_UPDATE_SQL, /where id = \$5 and shop_id = \$6/);
    const form = ui.slice(ui.indexOf("const add = useMutation"), ui.indexOf("const setRoleMut"));
    assert.match(form, /upsertEmployee\(\{ data: \{ name, email, role \} \}\)/);
    assert.doesNotMatch(ui, /BOSS/);
  });
});

describe("shop_id still fences the row", () => {
  let q: <T>(text: string, params?: unknown[]) => Promise<T[]>;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
    `);
    q = async <T,>(text: string, params: unknown[] = []) => (await db.query(text, params)).rows as T[];
  });

  it("finds and renames only the person in this shop", async () => {
    const added = await q<{ id: number }>(
      `insert into employees (shop_id, name, email, role, active)
       values ('harbor', 'Pat Sample', 'pat.sample@example.com', 'chief_estimator', true)
       returning id`,
    );
    const other = await q<{ id: number }>(
      `insert into employees (shop_id, name, email, role, active)
       values ('other-shop', 'Pat Estimator', 'pat@shop.local', 'estimator', true)
       returning id`,
    );
    const id = Number(added[0]!.id);
    const otherId = Number(other[0]!.id);
    const ask = q as QueryRows<{ email: string; name: string; active: boolean }>;
    const here = await employeeForInvite(ask, id, "harbor");
    assert.equal(here?.email, "pat.sample@example.com");
    assert.equal(here?.name, "Pat Sample");
    assert.equal(await employeeForInvite(ask, id, "owner-user-id"), null);
    assert.equal(await employeeForInvite(ask, otherId, "harbor"), null);

    const write = q as QueryRows<{ id: number }>;
    await updateEmployeeInShop(write, {
      id,
      name: "Pat Sample",
      email: "pat.sample@example.com",
      role: "chief_estimator",
      active: true,
      shopId: "harbor",
    });
    const named = await q<{ name: string }>(`select name from employees where id = $1`, [id]);
    assert.equal(named[0]!.name, "Pat Sample");
    await assert.rejects(
      () =>
        updateEmployeeInShop(write, {
          id,
          name: "Wrong shop",
          email: "pat.sample@example.com",
          role: "chief_estimator",
          active: true,
          shopId: "owner-user-id",
        }),
      /Employee not in this shop/,
    );
    await assert.rejects(
      () =>
        updateEmployeeInShop(write, {
          id: otherId,
          name: "Pat from harbor",
          email: "pat@shop.local",
          role: "estimator",
          active: true,
          shopId: "harbor",
        }),
      /Employee not in this shop/,
    );
    const after = await q<{ id: number; name: string }>(`select id, name from employees order by id`);
    assert.equal(after.find((r) => Number(r.id) === id)?.name, "Pat Sample");
    assert.equal(after.find((r) => Number(r.id) === otherId)?.name, "Pat Estimator");
  });
});
