import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FIELD_WIDTH, deskSearch, legacyEmployeesPane, peopleSection } from "./people-desk.ts";

describe("People is one screen", () => {
  it("keeps the roster as the default and the record as a section", () => {
    assert.equal(peopleSection(undefined), "directory");
    assert.equal(peopleSection("record"), "record");
    assert.equal(peopleSection("employees"), "directory");
    assert.equal(legacyEmployeesPane("employees"), true);
    assert.equal(legacyEmployeesPane("people"), false);
    assert.deepEqual(deskSearch({}), {});
    assert.deepEqual(deskSearch({ pane: "people", section: "record" }), { section: "record" });
    assert.deepEqual(deskSearch({ pane: "roles", section: "record" }), { pane: "roles" });
    assert.deepEqual(deskSearch({ pane: "pockets" }), { pane: "modules" });
    assert.deepEqual(deskSearch({ pane: "employees" }), { pane: "employees" });
    assert.equal(peopleSection("org"), "org");
    assert.deepEqual(deskSearch({ section: "org" }), { section: "org" });
    assert.deepEqual(deskSearch({ pane: "roles", section: "org" }), { pane: "roles" });
  });

  it("redirects the old Human Resources pane onto the Record tab", () => {
    const desk = readFileSync(join(import.meta.dirname, "../routes/desk.tsx"), "utf8");
    const ui = readFileSync(join(import.meta.dirname, "../components/people-desk.tsx"), "utf8");
    assert.match(desk, /legacyEmployeesPane\(search\.pane\)/);
    assert.match(desk, /section: "record"/);
    assert.match(desk, /redirect\(/);
    assert.match(ui, /Roster/);
    assert.match(ui, /Org chart/);
    assert.match(ui, /Record/);
    assert.match(ui, /<ShopAccess/);
    assert.match(ui, /<EmployeeRecord/);
    assert.match(ui, /role="tablist"/);
    assert.doesNotMatch(ui, /\bUTC\b/);
    assert.doesNotMatch(desk, /\bUTC\b/);
  });

  it("sizes short fields narrow, names medium, and the address wide", () => {
    const record = readFileSync(join(import.meta.dirname, "../components/employee-record.tsx"), "utf8");
    const access = readFileSync(join(import.meta.dirname, "../components/shop-access.tsx"), "utf8");
    assert.match(record, /FIELD_WIDTH/);
    assert.match(record, /key: "phone", label: "Phone", width: "narrow"/);
    assert.match(record, /key: "postal", label: "Work postal", width: "narrow"/);
    assert.match(record, /key: "employeeNo", label: "Employee number", width: "narrow"/);
    assert.match(record, /key: "preferredName", label: "Preferred name", width: "medium"/);
    assert.match(record, /key: "address", label: "Work address", width: "wide"/);
    assert.match(record, /Personal addresses are not stored/);
    assert.match(record, /StickySaveBar/);
    assert.match(access, /sm:col-span-4/);
    assert.match(access, /sm:col-span-5/);
    assert.match(access, /sm:col-span-3/);
    assert.equal(FIELD_WIDTH.narrow.includes("max-w-"), true);
    assert.equal(FIELD_WIDTH.wide.includes("col-span-12"), true);
    assert.doesNotMatch(record, /\bUTC\b/);
  });
});
