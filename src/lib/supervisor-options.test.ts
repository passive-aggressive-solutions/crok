import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  employeeIdKey,
  managerPickerOptions,
  supervisorSaveError,
  supervisorSelectValue,
  type SupervisorPerson,
} from "./supervisor-options.ts";

function person(
  id: number | string,
  name: string,
  extra: Partial<Pick<SupervisorPerson, "userId" | "active" | "isManager">> = {},
): SupervisorPerson {
  return { id, name, userId: "login", active: true, isManager: false, ...extra };
}

const ann = person(1, "Ann");
const sue = person(2, "Sue", { isManager: true, userId: "sue" });
const pat = person(3, "Pat", { isManager: true, userId: "pat" });
const cam = person(4, "Cam", { isManager: true, userId: null });
const ira = person(5, "Ira", { isManager: true, userId: "ira", active: false });
const bob = person(6, "Bob");

describe("manager dropdown options", () => {
  it("lists an active manager with no login as a disabled option after the people who can be picked", () => {
    const options = managerPickerOptions(ann, [cam, ira, bob, pat, ann, sue], null);
    assert.deepEqual(
      options.map((row) => [row.label, row.disabled, row.id]),
      [
        ["Pat", false, "3"],
        ["Sue", false, "2"],
        ["Cam (no login yet)", true, "4"],
      ],
    );
  });

  it("keeps the saved manager in the options so the select does not fall back to Owner / admin", () => {
    // The old list dropped the current manager. The select value then matched no
    // option, and the control showed the first row.
    const saved = 2;
    const options = managerPickerOptions(ann, [pat, sue, cam, bob], saved);
    const chosen = options.find((row) => row.id === supervisorSelectValue(saved));
    if (!chosen) throw new Error("saved manager must be an option");
    assert.equal(chosen.disabled, false);
    assert.equal(chosen.label, "Sue");
    assert.deepEqual(
      options.map((row) => row.id),
      ["3", "2", "4"],
    );
  });

  it("matches a saved supervisor id that arrives as a number, a numeric string, or a bigint", () => {
    const people = [person("1", "Ann"), person(2, "Sue", { isManager: true, userId: "sue" })];
    for (const saved of [2, "2", "02", 2n] as const) {
      const options = managerPickerOptions(people[0], people, saved);
      assert.equal(employeeIdKey(saved), "2");
      assert.equal(supervisorSelectValue(saved), "2");
      assert.equal(
        options.some((row) => row.id === "2" && row.label === "Sue" && !row.disabled),
        true,
      );
    }
    assert.equal(employeeIdKey(null), null);
    assert.equal(supervisorSelectValue(null), "");
    assert.equal(employeeIdKey(" 12 "), "12");
  });

  it("hides inactive people, and never lists someone as their own manager", () => {
    const options = managerPickerOptions(sue, [sue, cam, ira, pat, bob], 2);
    assert.deepEqual(
      options.map((row) => row.label),
      ["Pat", "Cam (no login yet)"],
    );
    assert.equal(
      options.some((row) => row.id === "2" || row.id === "5" || row.id === "6"),
      false,
    );
  });

  it("still shows a saved supervisor who is no longer a manager", () => {
    const options = managerPickerOptions(ann, [sue, bob, ira], bob.id);
    assert.deepEqual(
      options.map((row) => [row.label, row.disabled]),
      [
        ["Sue", false],
        ["Bob (not a manager)", false],
      ],
    );
  });

  it("shows the server's reason when a save is rejected", () => {
    const reason = "Cam has not signed in yet, so they cannot approve.";
    assert.equal(supervisorSaveError(new Error(reason)), reason);
    assert.equal(supervisorSaveError({ message: reason }), reason);
    assert.equal(supervisorSaveError("Could not save the manager."), "Could not save the manager.");
    assert.equal(supervisorSaveError(null), "Could not save");
  });

  it("does not change who the server will accept, and the owner row stays a dash", () => {
    const approvals = readFileSync(join(import.meta.dirname, "approvals.ts"), "utf8");
    const picker = readFileSync(
      join(import.meta.dirname, "../components/supervisor-picker.tsx"),
      "utf8",
    );
    assert.match(
      approvals,
      /if \(sup && !sup\.user_id\) throw new Error\(`\$\{sup\.name\} has not signed in yet, so they cannot approve\.`\)/,
    );
    assert.match(
      approvals,
      /if \(sup && sup\.is_manager !== true\) throw new Error\(`\$\{sup\.name\} is not a manager\. Mark Is manager before they can approve\.`\)/,
    );
    assert.match(
      picker,
      /if \(emp\.role === "owner"\) return <span className="text-xs text-muted">—<\/span>;/,
    );
    assert.match(picker, /managerPickerOptions\(/);
    assert.match(picker, /<option value="">Owner \/ admin<\/option>/);
    assert.match(picker, /disabled=\{option\.disabled\}/);
    assert.match(picker, /role="alert"/);
    assert.match(picker, /invalidateQueries\(\{ queryKey: SUPERVISORS_KEY \}\)/);
    assert.doesNotMatch(picker, /currentPerson\?\.id/);
  });
});
