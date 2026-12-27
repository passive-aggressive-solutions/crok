import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { APP_MODULES, moduleForPath, moduleTitle, toolsForModule, type ChromeModule } from "./modules.ts";
import { screenByNo } from "./screens.ts";

const CHROME: ChromeModule[] = ["me", "estimate", "expense", "crok", "storage", "apps", "chat", "job", "time", "labor", "report", "account", "recruit"];

describe("header titles", () => {
  it("no module title is ALL CAPS except the CRM acronym; labels stay as stored", () => {
    for (const mod of APP_MODULES) {
      const t = moduleTitle(mod);
      if (mod.id === "crm") continue;
      assert.notEqual(t, t.toUpperCase(), `${mod.id} title "${t}" is all caps`);
    }
    const labels = Object.fromEntries(APP_MODULES.map((m) => [m.id, m.label]));
    assert.equal(labels.me, "ME");
    assert.equal(labels.storage, "SANDBOX");
    assert.equal(labels.account, "ACCOUNT");
    assert.equal(labels.crok, "CROKPIT");
  });
  it("every module the header can show has a title-case title (no ALL CAPS)", () => {
    for (const id of CHROME) {
      const mod = APP_MODULES.find((m) => m.id === id);
      assert.ok(mod, `module ${id}`);
      const t = moduleTitle(mod);
      assert.match(t, /^[A-Z][a-z]/, `${id} title "${t}" should start Title case`);
      assert.notEqual(t, t.toUpperCase(), `${id} title "${t}" is all caps`);
      assert.ok(toolsForModule(id), id);
    }
  });
  it("names the renamed modules as Doug asked", () => {
    const t = (id: string) => moduleTitle(APP_MODULES.find((m) => m.id === id)!);
    assert.equal(t("me"), "Me");
    assert.equal(t("job"), "Job");
    assert.equal(t("account"), "Account");
    assert.equal(t("storage"), "Sandbox");
    assert.equal(t("crok"), "Pit");
    assert.equal(t("crm"), "CRM");
  });
});

describe("module pages: no pill that just repeats the page title", () => {
  it("drops Threads, Sandbox, New expense and Reports pills; tabs still route", () => {
    const gone = ["chat-home", "storage-home", "new-expense", "reports-home"];
    for (const id of CHROME) {
      for (const t of toolsForModule(id)) assert.ok(!gone.includes(t.id), `${id} still has ${t.id}`);
    }
    const to = (id: string) => APP_MODULES.find((m) => m.id === id)!.to;
    assert.equal(to("chat"), "/chat");
    assert.equal(to("storage"), "/storage");
    assert.equal(to("expense"), "/expense");
    assert.equal(to("report"), "/reports");
  });
});

describe("module pages: no do-nothing buttons", () => {
  it("no module has a placeholder (noop) Settings or Print button", () => {
    for (const id of CHROME) {
      for (const t of toolsForModule(id)) {
        assert.notEqual(t.action, "noop", `${id} has placeholder ${t.label}`);
        if (t.label === "Settings") assert.ok(t.to, `${id} Settings must link somewhere`);
        if (t.label === "Print") assert.ok(t.to || t.action === "print", `${id} Print must act`);
      }
    }
  });
  it("keeps the working ones", () => {
    const ids = (m: ChromeModule) => toolsForModule(m).map((t) => t.id);
    assert.ok(ids("estimate").includes("print-options"));
    const lists = toolsForModule("estimate").find((t) => t.id === "lists");
    assert.equal(lists?.label, "Tab lists");
    assert.equal(lists?.to, "/lists");
    assert.equal(lists?.screenNo, 190);
    assert.equal(screenByNo(190)?.module, "estimate");
    assert.equal(screenByNo(190)?.stage, screenByNo(150)?.stage);
    // Print lives on the page (shared PrintButton), not in the module pages.
    assert.ok(!ids("estimate").includes("print"));
    assert.ok(ids("chat").includes("chat-settings"));
    // Settings (job numbers, folders, starter files and cost codes by industry) lives under Jobs.
    assert.ok(ids("job").includes("field-settings"));
    assert.ok(!ids("crok").includes("desk-pockets"));
    assert.ok(!ids("job").includes("field-folders"));
    assert.ok(ids("me").includes("me-settings"));
    assert.ok(ids("crok").includes("desk-settings"));
  });
});

describe("route to module", () => {
  it("/recruit is its own module, not the Estimate fallback", () => {
    assert.equal(moduleForPath("/recruit"), "recruit");
    assert.equal(moduleForPath("/recruit/abc"), "recruit");
    assert.deepEqual(toolsForModule("recruit"), []);
    assert.equal(moduleTitle(APP_MODULES.find((m) => m.id === "recruit")!), "Recruit");
  });
  it("shop import stays on Account", () => {
    assert.equal(moduleForPath("/import"), "account");
    assert.equal(toolsForModule("account").find((t) => t.id === "account-import")?.to, "/import");
  });
  it("/labor is its own module", () => {
    assert.equal(moduleForPath("/labor"), "labor");
    assert.equal(moduleForPath("/labor/board"), "labor");
    assert.deepEqual(toolsForModule("labor"), []);
    assert.equal(moduleTitle(APP_MODULES.find((m) => m.id === "labor")!), "Labor & Resources");
  });
  it("every tab module's own page maps back to that module", () => {
    for (const mod of APP_MODULES) {
      if (mod.tab === false || !mod.to || mod.status === "planned") continue;
      if (mod.id === "mail") continue; // Mail opens the inbox, which lives under Me
      assert.equal(moduleForPath(mod.to), mod.id, `${mod.id} (${mod.to}) maps to ${moduleForPath(mod.to)}`);
    }
  });
});
