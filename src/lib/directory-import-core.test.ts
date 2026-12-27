import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyDirectoryPlan,
  directoryProtectedRefusal,
  parseDirectoryFile,
  planDirectoryImport,
  type DirectoryPerson,
  type RowQuery,
} from "./directory-import-core.ts";
import { PROTECTED_SHOP_EMAIL } from "./shop.ts";

const allowed = ["admin", "it_admin", "it", "chief_estimator", "estimator", "viewer"];
const planted = "planted-directory-value-9f3a";

describe("directory file", () => {
  it("reads CSV and LDIF and drops password columns", () => {
    const csv = [
      "Name,Email,Role,windows_login,license_seat,password",
      `Jane Doe,Jane@Example.com,Estimator,jane,Microsoft 365 Apps,${planted}`,
      "Bob Owner,bob@example.com,owner,bob,Apps,",
    ].join("\n");
    const csvPeople = parseDirectoryFile("people.csv", csv, allowed);
    assert.equal(JSON.stringify(csvPeople).includes(planted), false);
    assert.equal(csvPeople[0]?.email, "jane@example.com");
    assert.equal(csvPeople[0]?.role, "estimator");
    assert.equal(csvPeople[0]?.windowsLogin, "jane");
    assert.equal(csvPeople[0]?.licenseSeat, "Microsoft 365 Apps");
    assert.equal(csvPeople[1]?.role, "viewer");

    const mail = Buffer.from("ada@example.com", "utf8").toString("base64");
    const ldif = [
      "dn: uid=ada,ou=people,dc=example,dc=com",
      "objectClass: inetOrgPerson",
      "cn: Ada Lovelace",
      `mail:: ${mail.slice(0, 8)}`,
      ` ${mail.slice(8)}`,
      "uid: ada",
      "employeeType: admin",
      "crokLicenseSeat: Microsoft 365 Apps",
      `userPassword: ${planted}`,
      "",
    ].join("\n");
    const ldifPeople = parseDirectoryFile("people.ldif", ldif, allowed);
    assert.equal(JSON.stringify(ldifPeople).includes(planted), false);
    assert.equal(ldifPeople[0]?.email, "ada@example.com");
    assert.equal(ldifPeople[0]?.name, "Ada Lovelace");
    assert.equal(ldifPeople[0]?.role, "admin");
    assert.equal(ldifPeople[0]?.windowsLogin, "ada");
    assert.equal(ldifPeople[0]?.licenseSeat, "Microsoft 365 Apps");
    assert.deepEqual(parseDirectoryFile("notes.txt", csv, allowed), []);
  });

  it("plans new people and seat updates without taking owner from the file", () => {
    const rows: DirectoryPerson[] = [
      { name: "Jane", email: "jane@example.com", role: "viewer", windowsLogin: "jane", licenseSeat: "Apps" },
      { name: "Jane 2", email: "jane@example.com", role: "it", windowsLogin: "jane2", licenseSeat: "" },
      { name: "Old", email: "old@example.com", role: "chief estimator", windowsLogin: "old", licenseSeat: "Seat" },
      { name: "Bad", email: "not-an-email", role: "estimator", windowsLogin: "", licenseSeat: "" },
    ];
    const plan = planDirectoryImport(["old@example.com"], rows, allowed);
    assert.equal(plan.add.length, 1);
    assert.equal(plan.add[0]?.email, "jane@example.com");
    assert.equal(plan.add[0]?.role, "it");
    assert.equal(plan.add[0]?.windowsLogin, "jane2");
    assert.equal(plan.update[0]?.role, "chief_estimator");
    assert.equal(plan.skipped, 2);
  });

  it("writes only this shop and never a password column", async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    const q: RowQuery = async <T>(text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      if (text.includes("insert into employees")) return [{ id: 7 }] as T[];
      if (text.includes("shop_roles")) return [{ defaults: JSON.stringify({ job: "edit", account: "none" }) }] as T[];
      return [] as T[];
    };
    const plan = planDirectoryImport(
      [],
      [{ name: "Jane", email: "jane@example.com", role: "estimator", windowsLogin: "jane", licenseSeat: "Apps" }],
      allowed,
    );
    const result = await applyDirectoryPlan(q, "shop-a", plan, [{ id: "job" }, { id: "account" }]);
    assert.deepEqual(result, { added: 1, updated: 0 });
    assert.ok(calls.some((call) => call.text.includes("employees") && call.params[0] === "shop-a"));
    assert.ok(calls.some((call) => call.text.includes("windows_seat") && call.params.includes("jane")));
    const flat = JSON.stringify(calls);
    assert.equal(flat.includes(planted), false);
    assert.equal(/password/i.test(calls.map((call) => call.text).join("\n")), false);
  });

  it("refuses the install-owner email and a developer email, even as admin", () => {
    const protectedEmails = ["doug@install.test", "dev@example.com"];
    const csv = [
      "Name,Email,Role",
      "Install Owner,Doug@install.test,admin",
      "Dev Seat,dev@example.com,estimator",
      "Pat,pat@shop.test,viewer",
    ].join("\n");
    const parsed = parseDirectoryFile("people.csv", csv, allowed);
    assert.equal(parsed.find((person) => person.email === "doug@install.test")?.role, "admin");
    assert.equal(directoryProtectedRefusal(parsed, protectedEmails), PROTECTED_SHOP_EMAIL);
    const plan = planDirectoryImport([], parsed, allowed, protectedEmails);
    assert.deepEqual(plan.add.map((person) => person.email), ["pat@shop.test"]);
    assert.equal(plan.skipped, 2);
  });

  it("does not write a protected address even when the plan already lists it", async () => {
    let writes = 0;
    const q: RowQuery = async <T>() => {
      writes += 1;
      return [] as T[];
    };
    const owner = {
      name: "Install Owner",
      email: "doug@install.test",
      role: "admin",
      windowsLogin: "",
      licenseSeat: "",
    };
    const dev = { ...owner, name: "Dev", email: "dev@example.com", role: "estimator" };
    const result = await applyDirectoryPlan(
      q,
      "demo-shop",
      { add: [owner, dev], update: [owner], skipped: 0 },
      [],
      ["doug@install.test", "dev@example.com"],
    );
    assert.deepEqual(result, { added: 0, updated: 0 });
    assert.equal(writes, 0);
  });
});

describe("directory import stays behind sign-in and the scanner", () => {
  const root = join(import.meta.dirname, "..", "..");
  const server = readFileSync(join(root, "src/lib/directory-import.ts"), "utf8");
  const migration = readFileSync(join(root, "migrations/0172_windows_session.sql"), "utf8");

  it("scans before it reads the file, and an owner or admin is required", () => {
    const start = server.indexOf("export const importDirectory");
    const body = server.slice(start);
    assert.match(body, /authMiddleware/);
    assert.match(body, /canImportDirectory/);
    assert.match(body, /noteChange/);
    const parsedAt = body.indexOf("parseDirectoryFile");
    const refusalAt = body.indexOf("directoryProtectedRefusal");
    const planAt = body.indexOf("planDirectoryImport");
    const applyAt = body.indexOf("applyDirectoryPlan");
    const stepAt = body.indexOf("commitMajorStep(");
    assert.ok(body.indexOf("requireCleanUpload") >= 0 && body.indexOf("requireCleanUpload") < parsedAt);
    assert.ok(refusalAt > parsedAt);
    assert.ok(refusalAt < planAt && refusalAt < applyAt);
    assert.ok(stepAt > planAt && stepAt < applyAt);
    assert.match(body, /directory\.import/);
    assert.match(body, /refreshOwners\(\)/);
    assert.match(body, /protectedShopEmails\(\)/);
    assert.doesNotMatch(body, /console\./);
    assert.equal(body.includes(planted), false);
  });

  it("migration 0172 has no password column and leaves 0156 unused", () => {
    assert.match(migration, /create table if not exists windows_launch/);
    assert.match(migration, /create table if not exists windows_seat/);
    assert.match(migration, /force row level security/);
    assert.doesNotMatch(migration, /\bpassword\b/i);
    assert.match(migration, /0170 and 0171 are unused/);
    assert.match(migration, /0156 is reserved/);
    assert.equal(migration.includes("0156_"), false);
  });
});
