/**
 * Roster find is a pure function. The person dialog keeps the same saves
 * the inline row used: name, membership, status, manager, invite.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_ROSTER_PREFS,
  ROSTER_SEARCH_MS,
  accessAtLeast,
  groupMemberships,
  membershipCount,
  membershipLine,
  parseRosterPrefs,
  reconcilePendingInvites,
  rosterCountText,
  rosterFind,
  rosterPrefsDirty,
  rosterQueryMatch,
  rosterSignIn,
  rosterSlashFocus,
  rosterStorageKey,
  serializeRosterPrefs,
  type RosterFindPerson,
  type RosterPrefs,
} from "./roster-find.ts";

const root = join(import.meta.dirname, "..", "..");

function person(
  patch: Partial<RosterFindPerson> & Pick<RosterFindPerson, "id" | "name">,
): RosterFindPerson {
  return {
    email: `${patch.name.split(" ")[0]!.toLowerCase()}@sample.invalid`,
    role: "estimator",
    active: true,
    isManager: false,
    developer: false,
    userId: `user-${patch.id}`,
    invitePending: false,
    managerId: null,
    managerKnown: true,
    access: {},
    ...patch,
  };
}

const ada = person({
  id: 1,
  name: "Ada Sample",
  email: "ada@sample.invalid",
  role: "admin",
  isManager: true,
  developer: true,
  userId: "ada-user",
  access: { estimate: "admin", job: "edit" },
});
const bo = person({
  id: 2,
  name: "Bo Sample",
  email: "bo@sample.invalid",
  role: "estimator",
  active: false,
  userId: "bo-user",
  managerId: 1,
  access: { estimate: "edit" },
});
const cy = person({
  id: 3,
  name: "Cy Sample",
  email: "cy@sample.invalid",
  role: "viewer",
  userId: null,
  invitePending: true,
  managerId: 1,
  access: { estimate: "view" },
});
const dee = person({
  id: 4,
  name: "Dee Sample",
  email: "dee@sample.invalid",
  role: "estimator",
  userId: "",
  managerId: null,
  developer: false,
  access: { estimate: "none", time: "admin" },
});
const shop = [ada, bo, cy, dee];

function prefs(patch: Partial<RosterPrefs> = {}): RosterPrefs {
  return { ...DEFAULT_ROSTER_PREFS, status: "all", ...patch };
}

describe("roster find", () => {
  it("defaults to active people and counts N of M", () => {
    assert.equal(DEFAULT_ROSTER_PREFS.status, "active");
    const shown = rosterFind(shop, DEFAULT_ROSTER_PREFS);
    assert.deepEqual(
      shown.map((p) => p.name),
      ["Ada Sample", "Cy Sample", "Dee Sample"],
    );
    assert.equal(rosterCountText(shown.length, shop.length), "3 of 4 people");
    assert.equal(rosterPrefsDirty(DEFAULT_ROSTER_PREFS), false);
    assert.equal(rosterPrefsDirty(prefs()), true);
  });

  it("matches name and email, not the membership, and waits on each word", () => {
    assert.equal(rosterQueryMatch("Ada Sample", "ada@sample.invalid", "  ADA  "), true);
    assert.equal(rosterQueryMatch("Ada Sample", "ada@sample.invalid", "sample.invalid"), true);
    assert.equal(rosterQueryMatch("Ada Sample", "ada@sample.invalid", "ada sample"), true);
    assert.equal(rosterQueryMatch("Ada Sample", "ada@sample.invalid", "ada missing"), false);
    assert.equal(rosterQueryMatch("Ada Sample", "ada@sample.invalid", "admin"), false);
    const found = rosterFind(shop, prefs({ query: "bo@sample" }));
    assert.deepEqual(
      found.map((p) => p.id),
      [2],
    );
  });

  it("filters membership, status, manager, is manager, sign-in, developer, and module level", () => {
    assert.deepEqual(
      rosterFind(shop, prefs({ role: "estimator" })).map((p) => p.id),
      [2, 4],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ status: "inactive" })).map((p) => p.id),
      [2],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ manager: 1 })).map((p) => p.id),
      [2, 3],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ manager: "none" })).map((p) => p.id),
      [1, 4],
    );
    const loading = { ...bo, managerKnown: false, managerId: null };
    assert.deepEqual(
      rosterFind([loading], prefs({ manager: 9 })).map((p) => p.id),
      [2],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ isManager: "yes" })).map((p) => p.id),
      [1],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ isManager: "no" })).map((p) => p.id),
      [2, 3, 4],
    );
    assert.equal(rosterSignIn(ada), "login");
    assert.equal(rosterSignIn(cy), "pending");
    assert.equal(rosterSignIn(dee), "none");
    assert.equal(rosterSignIn({ userId: "  ", invitePending: true }), "pending");
    assert.deepEqual(
      rosterFind(shop, prefs({ signIn: "login" })).map((p) => p.id),
      [1, 2],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ signIn: "pending" })).map((p) => p.id),
      [3],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ signIn: "none" })).map((p) => p.id),
      [4],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ developer: "on" })).map((p) => p.id),
      [1],
    );
    const flagged = person({
      id: 9,
      name: "Dev Role",
      role: "developer",
      developer: false,
      userId: "x",
    });
    assert.deepEqual(rosterFind([flagged], prefs({ developer: "on" })), []);
    assert.equal(accessAtLeast("admin", "edit"), true);
    assert.equal(accessAtLeast("edit", "edit"), true);
    assert.equal(accessAtLeast("view", "edit"), false);
    assert.equal(accessAtLeast(undefined, "view"), false);
    assert.deepEqual(
      rosterFind(shop, prefs({ moduleId: "estimate", moduleMin: "edit" })).map((p) => p.id),
      [1, 2],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ moduleId: "time", moduleMin: "admin" })).map((p) => p.id),
      [4],
    );
  });

  it("sorts by name, membership label, then status", () => {
    const label = (role: string) =>
      role === "admin" ? "Admin" : role === "viewer" ? "Viewer" : "Estimator";
    assert.deepEqual(
      rosterFind(shop, prefs({ sort: "name" })).map((p) => p.name),
      ["Ada Sample", "Bo Sample", "Cy Sample", "Dee Sample"],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ sort: "role" }), label).map((p) => p.name),
      ["Ada Sample", "Bo Sample", "Dee Sample", "Cy Sample"],
    );
    assert.deepEqual(
      rosterFind(shop, prefs({ sort: "status" })).map((p) => p.name)[0],
      "Ada Sample",
    );
    assert.equal(rosterFind(shop, prefs({ sort: "status" })).at(-1)?.name, "Bo Sample");
  });

  it("remembers filters per user and drops a pending invite after sign-in", () => {
    assert.equal(rosterStorageKey("Ada User"), "crok.roster.adauser");
    assert.notEqual(rosterStorageKey("ada-user"), rosterStorageKey("bo-user"));
    const raw = serializeRosterPrefs(
      {
        ...DEFAULT_ROSTER_PREFS,
        query: "ada",
        role: "estimator",
        signIn: "pending",
        moduleId: "estimate",
      },
      [3, 3, 0, 1],
    );
    const parsed = parseRosterPrefs(raw);
    assert.equal(parsed.prefs.query, "ada");
    assert.equal(parsed.prefs.role, "estimator");
    assert.equal(parsed.prefs.status, "active");
    assert.equal(parsed.prefs.signIn, "pending");
    assert.equal(parsed.prefs.moduleId, "estimate");
    assert.equal(parsed.prefs.moduleMin, "edit");
    assert.deepEqual(parsed.pending, [3, 1]);
    assert.deepEqual(parseRosterPrefs("not json").prefs, DEFAULT_ROSTER_PREFS);
    assert.deepEqual(parseRosterPrefs('{"status":"nope","manager":"9"}').prefs.status, "active");
    assert.equal(parseRosterPrefs('{"manager":2}').prefs.manager, 2);
    assert.equal(parseRosterPrefs('{"manager":"none"}').prefs.manager, "none");
    assert.deepEqual(
      reconcilePendingInvites(
        [3, 1],
        [
          { id: 3, userId: "now-signed-in" },
          { id: 1, userId: null },
        ],
      ),
      [1],
    );
    assert.equal(ROSTER_SEARCH_MS >= 100 && ROSTER_SEARCH_MS <= 400, true);
  });

  it("groups memberships and keeps the old one-line summary for the count tooltip", () => {
    const cats = [
      { id: "estimate", label: "Estimate" },
      { id: "job", label: "Job" },
      { id: "time", label: "Time" },
    ];
    assert.equal(membershipLine(ada.access, cats), "Estimate admin · Job edit");
    assert.equal(membershipLine({}, cats), "No live modules");
    assert.equal(membershipCount(ada.access, cats), 2);
    assert.deepEqual(groupMemberships(ada.access, cats), [
      { level: "admin", labels: ["Estimate"] },
      { level: "edit", labels: ["Job"] },
    ]);
  });

  it("focuses find on slash unless the person is typing or the dialog is open", () => {
    assert.equal(rosterSlashFocus({ key: "/" }), true);
    assert.equal(rosterSlashFocus({ key: "/", targetTag: "INPUT" }), false);
    assert.equal(rosterSlashFocus({ key: "/", targetTag: "textarea" }), false);
    assert.equal(rosterSlashFocus({ key: "/", targetTag: "SELECT" }), false);
    assert.equal(rosterSlashFocus({ key: "/", editable: true }), false);
    assert.equal(rosterSlashFocus({ key: "/", metaKey: true }), false);
    assert.equal(rosterSlashFocus({ key: "/", dialogOpen: true }), false);
    assert.equal(rosterSlashFocus({ key: "k" }), false);
  });
});

describe("person dialog keeps the roster saves", () => {
  const ui = readFileSync(join(root, "src/components/shop-access.tsx"), "utf8");

  function fn(name: string): string {
    const start = ui.indexOf(`function ${name}`);
    assert.ok(start >= 0, name);
    const next = ui.indexOf("\nfunction ", start + 1);
    return ui.slice(start, next < 0 ? undefined : next);
  }

  it("opens from the row into tabs and does not edit in the list", () => {
    const row = fn("RosterRow");
    assert.match(row, /data-testid=\{`roster-row-/);
    assert.match(row, /onOpen\(emp\.id\)/);
    assert.doesNotMatch(
      row,
      /<Input|<Select|PersonName|SupervisorPicker|PersonInvite|setRoleMut|setActive/,
    );
    const dialog = fn("PersonDialog");
    assert.match(dialog, /data-testid="person-dialog"/);
    assert.match(dialog, /role="tablist"/);
    assert.match(dialog, /PERSON_TABS/);
    assert.match(ui, /label: "Profile"/);
    assert.match(ui, /label: "Access"/);
    assert.match(ui, /label: "Sign-in"/);
    assert.match(dialog, /data-testid="person-prev"/);
    assert.match(dialog, /data-testid="person-next"/);
    assert.match(dialog, /<PersonName/);
    assert.match(dialog, /disabled=\{!canEdit\}/);
    assert.match(dialog, /onRole\(e\.target\.value\)/);
    assert.match(dialog, /onActive\(e\.target\.value === "on"\)/);
    assert.match(dialog, /Move My Files to owner/);
    assert.match(dialog, /<SupervisorPicker/);
    assert.match(dialog, /<ManagerFlag/);
    assert.match(dialog, /<DeveloperFlag/);
    assert.match(dialog, /<MeritMarks/);
    assert.match(dialog, /<PersonInvite/);
    assert.match(dialog, /groupMemberships/);
    assert.match(
      ui,
      /onRole=\{\(role\) => setRoleMut\.mutate\(\{ employeeId: open\.id, role \}\)\}/,
    );
    assert.match(ui, /onActive=\{\(active\) => setActive\.mutate\(\{ id: open\.id, active \}\)\}/);
    assert.match(ui, /applyRoleDefaults/);
    assert.match(ui, /setEmployeeActive/);
    assert.match(ui, /moveEmployeeFiles/);
    const name = fn("PersonName");
    assert.match(name, /upsertEmployee\(\{ data: employeeNameSave\(emp, next\) \}\)/);
    assert.match(name, /mode: "text"/);
    const invite = fn("PersonInvite");
    assert.match(invite, /if \(!canEdit \|\| !emp\.email \|\| !emp\.active\) return null/);
    assert.match(invite, /inviteEmployeeId\(emp\.id\)/);
    assert.match(invite, /<InviteLink employeeId=\{employeeId\} onSent=\{onSent\}/);
    const link = fn("InviteLink");
    assert.match(link, /issueEmployeeInvite\(\{ data: \{ employeeId \} \}\)/);
    assert.match(link, /onSent\?\.\(employeeId\)/);
    assert.match(ui, /rosterFind\(/);
    assert.match(ui, /ROSTER_SEARCH_MS/);
    assert.match(ui, /rosterSlashFocus\(/);
    assert.match(ui, /rosterStorageKey\(userId\)/);
    assert.match(ui, /serializeRosterPrefs\(prefs, pending\)/);
    assert.match(ui, /DEFAULT_ROSTER_PREFS/);
    assert.match(ui, /data-testid="roster-count"/);
    assert.match(ui, /data-testid="roster-clear"/);
    assert.doesNotMatch(ui, /BOSS/);
    assert.doesNotMatch(ui, /\bUTC\b/);
  });

  it("keeps header and rows on one fixed grid so a badge cannot shift the columns", () => {
    const declared = /const ROSTER_COLUMNS =\s*"([^"]+)"/.exec(ui);
    assert.ok(declared, "shared column template");
    const columns = declared?.[1] ?? "";
    assert.equal(
      columns,
      "sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_4.75rem_minmax(0,0.9fr)_11rem_2.5rem]",
    );
    assert.doesNotMatch(columns, /auto/);
    assert.equal(ui.split("ROSTER_COLUMNS").length - 1, 3);
    const headerAt = ui.indexOf('data-testid="roster-list"');
    const header = ui.slice(headerAt, ui.indexOf("peopleQ.isPending", headerAt));
    assert.match(header, /\$\{ROSTER_COLUMNS\}/);
    assert.doesNotMatch(header, /grid-cols-\[[^\]]*auto/);
    const row = fn("RosterRow");
    assert.match(row, /\$\{ROSTER_COLUMNS\}/);
    assert.doesNotMatch(row, /grid-cols-\[[^\]]*auto/);
    assert.match(row, /className="min-w-0 truncate text-muted sm:text-fg" title=\{role\}/);
    assert.match(row, /className="min-w-0 truncate text-muted" title=\{manager\}/);
    assert.match(row, /sm:contents/);
    const flags = row.indexOf('title="Developer flag"');
    const count = row.indexOf("aria-label={`${modules} modules`}");
    assert.ok(flags > 0 && count > flags);
    assert.match(row.slice(flags, count), /sm:justify-end/);
  });
});
