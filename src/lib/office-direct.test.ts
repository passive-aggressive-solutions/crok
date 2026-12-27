import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_MODULES } from "./modules.ts";
import {
  APP_ITEM_IDS,
  applicationPages,
  appItemActiveId,
  expandAppPins,
  expandAppsModule,
  headerModules,
  modulePages,
  resolvePins,
  sidebarMenuGroups,
  type NavViewer,
} from "./nav-rail.ts";
import {
  arrivalWantsBlank,
  blankOfficeLabel,
  blankOfficeName,
  blankTarget,
  intentFor,
  officeHasBlank,
  officeIntent,
} from "./office-direct-core.ts";
import {
  JOB_COPY_FOLDER,
  jobsVisible,
  matchJob,
  mineFolderRows,
  officeExtFor,
  opensIn,
  parseRecent,
  placeLabel,
  pushRecent,
  RECENT_MAX,
  recentFromPick,
  recentKey,
  saveName,
} from "./crok-file-picker-core.ts";

const src = (rel: string) => readFileSync(join(import.meta.dirname, rel), "utf8");
const allAccess = Object.fromEntries(APP_MODULES.map((m) => [m.id, "admin"]));
const owner: NavViewer = { isOwner: true, isDeveloper: false, access: allAccess, canEnterCrokpit: true };

describe("office open-to-blank (S-700)", () => {
  it("names a blank with the app and the CROK time zone, without a colon", () => {
    // 14:58 UTC is 9:58 AM in New York (EST).
    const at = new Date("2026-12-10T14:58:00Z");
    assert.equal(blankOfficeName("cell", at), "Spreadsheet 2026-12-10 9.58 AM");
    assert.equal(blankOfficeName("cell", at, "America/New_York"), "Spreadsheet 2026-12-10 9.58 AM");
    assert.equal(blankOfficeName("word", new Date("2026-01-02T18:05:00Z")), "Document 2026-01-02 1.05 PM");
    assert.equal(blankOfficeName("slide", new Date("2026-01-02T05:00:00Z")), "Presentation 2026-01-02 12.00 AM");
    assert.doesNotMatch(blankOfficeName("cell", at), /:/);
    assert.equal(blankOfficeLabel("pdf"), "PDF");
  });

  it("a browser that reports UTC still gets the configured CROK zone in the name", () => {
    const device = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      // The reported case: 9:34 AM ET showed as 2.34 PM in the tab.
      const at = new Date("2026-12-16T14:34:00Z");
      assert.equal(blankOfficeName("cell", at), "Spreadsheet 2026-12-16 9.34 AM");
      assert.equal(blankOfficeName("cell", at, "America/Denver"), "Spreadsheet 2026-12-16 7.34 AM");
      assert.equal(blankOfficeName("cell", at, "America/Los_Angeles"), "Spreadsheet 2026-12-16 6.34 AM");
      // Summer time.
      assert.equal(blankOfficeName("cell", new Date("2026-07-01T16:05:00Z")), "Spreadsheet 2026-07-01 12.05 PM");
      // The date rolls back across midnight UTC.
      assert.equal(blankOfficeName("word", new Date("2026-12-17T03:10:00Z")), "Document 2026-12-16 10.10 PM");
      // Missing or bad zone: America/New_York.
      assert.equal(blankOfficeName("cell", at, ""), "Spreadsheet 2026-12-16 9.34 AM");
      assert.equal(blankOfficeName("cell", at, null), "Spreadsheet 2026-12-16 9.34 AM");
      assert.equal(blankOfficeName("cell", at, "Not/AZone"), "Spreadsheet 2026-12-16 9.34 AM");
    } finally {
      if (device === undefined) delete process.env.TZ;
      else process.env.TZ = device;
    }
    const core = src("office-direct-core.ts");
    assert.doesNotMatch(core, /now\.getHours\(\)|now\.getMonth\(\)|now\.getDate\(\)/);
    const desk = src("../components/office-desk.tsx");
    assert.doesNotMatch(desk, /blankOfficeName\(kind, new Date\(\)\)/);
    assert.match(desk, /myOfficeTimeZone/);
  });

  it("PDF has no blank: a sidebar click opens the picker", () => {
    assert.equal(officeHasBlank("pdf"), false);
    assert.equal(officeHasBlank("cell"), true);
    assert.equal(intentFor("pdf", "new"), "open");
    assert.equal(intentFor("cell", "new"), "new");
    assert.equal(officeIntent({ new: "1" }), "new");
    assert.equal(officeIntent(new URLSearchParams("open=1")), "open");
    assert.equal(officeIntent({}), null);
    assert.equal(officeIntent(new URLSearchParams('new=%221%22')), "new");
    assert.equal(officeIntent(new URLSearchParams('open=%221%22')), "open");
  });

  it("reuses an untouched blank, then an empty tab, then a new tab, then refuses", () => {
    const ids = ["1", "2", "3", "4"];
    const none = () => false;
    assert.deepEqual(blankTarget([{ id: "1", docId: "new" }], "1", 4, ids, none), { pane: "1", add: false });
    assert.deepEqual(
      blankTarget([{ id: "1", docId: "aaaa" }, { id: "2", docId: null }], "1", 4, ids, none),
      { pane: "2", add: false },
    );
    assert.deepEqual(blankTarget([{ id: "1", docId: "aaaa" }], "1", 4, ids, none), { pane: "2", add: true });
    const full = ids.map((id) => ({ id, docId: `doc${id}` }));
    assert.equal(blankTarget(full, "1", 4, ids, none), null);
    assert.deepEqual(blankTarget(full, "1", 4, ids, (p) => p.id === "3"), { pane: "3", add: false });
    assert.equal(arrivalWantsBlank("cell", [{ id: "1", docId: null }]), true);
    assert.equal(arrivalWantsBlank("cell", [{ id: "1", docId: "abc" }]), false);
    assert.equal(arrivalWantsBlank("pdf", []), false);
  });

  it("adds no time-based sweep of blanks", () => {
    for (const file of ["office-direct-core.ts", "../components/office-desk.tsx", "../components/office-host.tsx"]) {
      const text = src(file);
      assert.doesNotMatch(text, /sweepPending|expiresAt|maxAge/, file);
    }
  });
});

describe("apps are in the Applications flyout", () => {
  const mods = headerModules(owner);
  const appPages = modulePages("apps", { windowsShown: true, crokpitShut: false });
  const allPins = resolvePins(null, mods.map((m) => m.id));

  it("drops the Apps launcher page", () => {
    assert.ok(!appPages.some((p) => p.id === "apps-home"));
    assert.match(src("../routes/apps.index.tsx"), /redirect\(\{ to: "\/apps\/spreadsheet"/);
  });

  it("Applications is one row in the Apps spot; its flyout lists the allowed apps in Doug's order", () => {
    const { groups, lookup } = sidebarMenuGroups(mods, allPins, null, appPages);
    const apps = groups.find((g) => g.id === "apps");
    assert.ok(apps);
    assert.deepEqual(apps.items.map((i) => i.id), ["apps"]);
    assert.equal(lookup.get("apps")?.label, "Applications");
    assert.ok(!groups.flatMap((g) => g.items.map((i) => i.id)).some((id) => id.startsWith("apps-")));
    const flyout = applicationPages(appPages);
    assert.deepEqual(flyout.map((p) => p.id), [...APP_ITEM_IDS]);
    assert.deepEqual(flyout[0].search, { new: "1" });
    assert.deepEqual(flyout.find((p) => p.id === "apps-pdf")?.search, { open: "1" });
    const order = groups.map((g) => g.id);
    assert.ok(order.indexOf("apps") < order.indexOf("tools"));
  });

  it("keeps the per-app checks: Windows shows only when it is allowed; no apps hides Applications", () => {
    const noWin = modulePages("apps", { windowsShown: false, crokpitShut: false });
    const ids = applicationPages(noWin).map((p) => p.id);
    assert.ok(!ids.includes("apps-windows"));
    assert.ok(ids.includes("apps-spreadsheet"));
    const none = sidebarMenuGroups(mods, allPins, null, []).groups.flatMap((g) => g.items.map((i) => i.id));
    assert.ok(!none.some((id) => id.startsWith("apps")));
    // Without the app list (callers that do not pass it) Applications stays hidden too.
    assert.ok(!sidebarMenuGroups(mods, allPins, null).groups.flatMap((g) => g.items.map((i) => i.id)).includes("apps"));
  });

  it("a pin saved for an old app row keeps Applications pinned", () => {
    const ids = sidebarMenuGroups(mods, ["job", "apps-pdf"], null, appPages).groups.flatMap((g) => g.items.map((i) => i.id));
    assert.ok(ids.includes("apps"));
    assert.ok(ids.includes("job"));
    assert.ok(!ids.includes("chat"));
    assert.deepEqual(expandAppPins(["job", "apps"], ["apps-pdf", "apps-windows"]), ["job", "apps-pdf", "apps-windows"]);
    assert.equal(appItemActiveId("apps", "/apps/pdf", appPages), "apps-pdf");
  });

  it("network map stays out of the menu", () => {
    const { lookup } = sidebarMenuGroups(mods, allPins, null, appPages);
    for (const mod of lookup.values()) assert.notEqual(mod.to, "/network-map");
  });
});

describe("CROK file picker", () => {
  it("only lists files the editor opens", () => {
    assert.equal(officeExtFor("cell"), "xlsx");
    assert.equal(opensIn("cell", "Budget.XLSX"), true);
    assert.equal(opensIn("cell", "Budget.csv"), false);
    assert.equal(opensIn("pdf", "plan.pdf"), true);
  });

  it("follows Job rights: open needs view, save needs edit", () => {
    assert.equal(jobsVisible("open", { view: true, edit: false }), true);
    assert.equal(jobsVisible("save", { view: true, edit: false }), false);
    assert.equal(jobsVisible("open", null), false);
  });

  it("checks names and keeps the extension", () => {
    assert.deepEqual(saveName("Budget", "cell"), { ok: true, base: "Budget", filename: "Budget.xlsx" });
    assert.deepEqual(saveName("Budget.xlsx", "cell"), { ok: true, base: "Budget", filename: "Budget.xlsx" });
    assert.equal(saveName("", "cell").ok, false);
    assert.equal(saveName("a:b", "cell").ok, false);
    assert.equal(saveName("Budget.docx", "cell").ok, false);
  });

  it("builds folder rows, labels and job search", () => {
    const rows = mineFolderRows(["Office/Reports"], [{ folder: "Bids" }]);
    assert.deepEqual(rows.map((r) => [r.path, r.depth]), [["Bids", 0], ["Office", 0], ["Office/Reports", 1]]);
    assert.equal(placeLabel({ source: "mine", folder: "" }), "My files");
    assert.equal(placeLabel({ source: "job", number: "000123-2026", folder: "Drawings" }), "Job 000123-2026 / Drawings");
    assert.equal(matchJob({ number: "000123-2026", name: "Plant", client: "Acme" }, "acme"), true);
    assert.equal(matchJob({ number: "000123-2026", name: "Plant" }, "zzz"), false);
    assert.equal(JOB_COPY_FOLDER, "Office/Job copies");
  });

  it("keeps a short, per-person Recent list", () => {
    assert.equal(recentKey("u1"), "crok-file-recent:v1:u1");
    let list = [] as ReturnType<typeof parseRecent>;
    for (let i = 0; i < RECENT_MAX + 3; i++) {
      list = pushRecent(list, recentFromPick({ source: "mine", id: i.toString(16).padStart(16, "0"), name: `F${i}`, ext: "xlsx", folder: "" }, i));
    }
    assert.equal(list.length, RECENT_MAX);
    list = pushRecent(list, recentFromPick({ source: "mine", id: (14).toString(16).padStart(16, "0"), name: "F14", ext: "xlsx", folder: "" }, 99));
    assert.equal(list.filter((e) => e.source === "mine" && e.id === (14).toString(16).padStart(16, "0")).length, 1);
    assert.deepEqual(parseRecent(JSON.stringify(list)), list);
    assert.deepEqual(parseRecent("not json"), []);
  });
});

describe("job files open and save in place", () => {
  it("saves to a job through the scanned path and refuses a file someone else holds", () => {
    const save = src("office-save.ts");
    const jobs = src("field-jobs.ts");
    assert.match(save, /saveOfficeToJobFile/);
    const fn = save.slice(save.indexOf("export const saveOfficeToJobFile"));
    assert.match(fn, /storeShopFile/);
    assert.match(fn, /replaceJobFileFromShelf/);
    const replace = jobs.slice(jobs.indexOf("export async function replaceJobFileFromShelf"));
    assert.match(replace.slice(0, 2500), /JOB_FILE_HELD/);
    assert.match(replace.slice(0, 2500), /requireJobFileEditor/);
  });

  it("a job file is edited through a working copy in My files", () => {
    const open = src("office-job-open.ts");
    assert.match(open, /readFieldFile/);
    assert.match(open, /JOB_COPY_FOLDER|Job copies/);
    const desk = src("../components/office-desk.tsx");
    assert.match(desk, /copyJobFileForEditing/);
    assert.match(desk, /CrokFilePicker/);
  });
});
