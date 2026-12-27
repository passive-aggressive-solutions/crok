import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ROLE_RANK } from "./contract-review-core.ts";
import {
  LIST_LOCK_CONFIRM,
  LIST_LOCK_CONFIRM_LABEL,
  LIST_LOCK_HELD,
  LIST_LOCK_RANK_DENIED,
  canLockListItems,
  importCommittedText,
  lineHourTotal,
  listLockConfirmLabel,
  listLockError,
  listLockPromptClick,
  listLockPromptStart,
  listLockPromptType,
  listLockRank,
  sectionHourTitle,
  sectionHourTotal,
  shopHourTotal,
  shownLineHours,
  shownSectionHours,
  visibleLineHourColumns,
  type ListLockActor,
} from "./line-hours-core.ts";

const root = join(import.meta.dirname, "..", "..");

function actor(partial: Partial<ListLockActor> & Pick<ListLockActor, "slug">): ListLockActor {
  return { label: partial.slug, rank: null, stored: false, ...partial };
}

describe("line hour columns", () => {
  const lines = [
    { qty: 2, engHours: 1.25, shopHours: 0, engOtHours: 0, suDbHours: 0, suDbOtHours: 0, sbHours: 0, sbOtHours: 0, shopWireHours: 0.5 },
    { qty: 1, engHours: 0, shopHours: 0 },
  ];

  it("keeps the eight types and hides a column that is zero for the whole section", () => {
    const shown = visibleLineHourColumns(lines, false).map((col) => col.header);
    assert.deepEqual(shown, ["EN", "WIRE"]);
    assert.equal(visibleLineHourColumns(lines, true).length, 8);
    assert.equal(lineHourTotal(2, 1.25), 2.5);
    assert.equal(shownLineHours(lines[0]), 3.5);
    assert.equal(shownLineHours(lines[1]), 0);
    assert.equal(shownSectionHours(lines), 3.5);
    assert.equal(sectionHourTotal(lines, "engHours"), 2.5);
    assert.equal(sectionHourTotal(lines, "shopHours"), 0);
    assert.equal(sectionHourTotal(lines, "shopWireHours"), 1);
    const shop = [
      { qty: 2, shopHours: 1, shopWireHours: 0.25, sbHours: 4, sbOtHours: 1 },
      { qty: 1, shopHours: 0, shopWireHours: 0, sbHours: 8 },
    ];
    assert.equal(shopHourTotal(shop), 2.5);
    assert.equal(sectionHourTotal(shop, "sbHours"), 16);
    assert.match(sectionHourTitle("shopHours"), /SH plus shop wire/);
    assert.match(sectionHourTitle("shopHours"), /Standby is not shop/);
    assert.match(sectionHourTitle("shopWireHours"), /Included in shop/);
    assert.match(sectionHourTitle("sbHours"), /Standby is not shop/);
    assert.match(sectionHourTitle("sbOtHours"), /Standby is not shop/);
    assert.equal(sectionHourTitle("engHours"), "DA Eng Hours");
  });
});

describe("list lock rank", () => {
  it("uses a saved shop_roles.rank, and the default only when that cell is blank", () => {
    assert.equal(DEFAULT_ROLE_RANK.chief_estimator, 40);
    assert.equal(listLockRank(actor({ slug: "chief_estimator" })), 40);
    assert.equal(listLockRank(actor({ slug: "estimator" })), 20);
    assert.equal(listLockRank(actor({ slug: "owner" })), 100);
    assert.equal(listLockRank(actor({ slug: "developer" })), null);
    assert.equal(listLockRank(actor({ slug: "it_admin", label: "IT Admin" })), null);
    assert.equal(listLockRank(actor({ slug: "lead", label: "Engineering Supervisor", rank: null, stored: true })), 40);
    assert.equal(listLockRank(actor({ slug: "chief_estimator", rank: 10, stored: true })), 10);
    assert.equal(listLockRank(actor({ slug: "estimator", rank: 40, stored: true })), 40);
  });

  it("allows rank 40 or higher and denies anything below", () => {
    assert.equal(canLockListItems(actor({ slug: "chief_estimator" })), true);
    assert.equal(canLockListItems(actor({ slug: "admin" })), true);
    assert.equal(canLockListItems(actor({ slug: "owner" })), true);
    assert.equal(canLockListItems(actor({ slug: "engineering_supervisor" })), true);
    assert.equal(canLockListItems(actor({ slug: "branch_manager" })), true);
    assert.equal(canLockListItems(actor({ slug: "president" })), true);
    assert.equal(canLockListItems(actor({ slug: "business_manager" })), true);
    assert.equal(canLockListItems(actor({ slug: "estimator" })), false);
    assert.equal(canLockListItems(actor({ slug: "viewer" })), false);
    assert.equal(canLockListItems(actor({ slug: "developer" })), false);
    assert.equal(canLockListItems(actor({ slug: "it", label: "IT" })), false);
    assert.equal(canLockListItems(actor({ slug: "lead", label: "Lead", rank: 40, stored: true })), true);
    assert.equal(canLockListItems(actor({ slug: "lead", label: "Lead", rank: 39, stored: true })), false);
    assert.equal(canLockListItems(actor({ slug: "chief_estimator", rank: 10, stored: true })), false);
    const below = actor({ slug: "estimator", rank: 20, stored: true });
    const floor = actor({ slug: "chief_estimator", rank: 40, stored: true });
    assert.equal(listLockError({ me: below, locked: false, confirm: "YES", action: "lock" }), LIST_LOCK_RANK_DENIED);
    assert.match(LIST_LOCK_RANK_DENIED, /Chief Estimator or higher/);
    assert.equal(listLockError({ me: floor, locked: false, confirm: "yes", action: "lock" }), LIST_LOCK_CONFIRM);
    assert.equal(listLockError({ me: floor, locked: false, confirm: "YES", action: "unlock" }), null);
    assert.equal(listLockError({ me: below, locked: true, action: "edit" }), LIST_LOCK_HELD);
    assert.equal(listLockError({ me: floor, locked: true, action: "delete" }), null);
  });
});

describe("list lock confirmation", () => {
  it("keeps the YES box closed until Lock is clicked, then requires YES", () => {
    const start = listLockPromptStart();
    assert.equal(start.open, false);
    assert.equal(listLockPromptType(start, "YES"), start);
    const opened = listLockPromptClick(start);
    assert.equal(opened.submit, false);
    assert.deepEqual(opened.prompt, { open: true, confirm: "" });
    assert.equal(listLockConfirmLabel(true), LIST_LOCK_CONFIRM_LABEL);
    assert.equal(LIST_LOCK_CONFIRM_LABEL, "Type YES to lock");
    const lowercase = listLockPromptClick(listLockPromptType(opened.prompt, "yes"));
    assert.equal(lowercase.submit, false);
    assert.equal(lowercase.prompt.confirm, "yes");
    const ready = listLockPromptType(opened.prompt, "YES");
    const sent = listLockPromptClick(ready);
    assert.equal(sent.submit, true);
    assert.equal(sent.prompt.confirm, "YES");
    const chief = actor({ slug: "chief_estimator", rank: 40, stored: true });
    assert.equal(listLockError({ me: chief, locked: false, confirm: ready.confirm, action: "lock" }), null);
    assert.equal(listLockError({ me: actor({ slug: "lead", rank: 39, stored: true }), locked: false, confirm: ready.confirm, action: "lock" }), LIST_LOCK_RANK_DENIED);
  });

  it("shows the labeled box on Lists only after Lock, and checks rank on the server", () => {
    const lists = readFileSync(join(root, "src/routes/lists.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/tab-items.ts"), "utf8");
    const open = lists.slice(lists.indexOf("lockPrompt.open"), lists.indexOf('data-testid="list-lock"'));
    assert.match(open, /data-testid="list-lock-confirm"/);
    assert.match(open, /listLockConfirmLabel\(locking\)/);
    assert.match(lists, /function askLock\(\) \{[\s\S]*listLockPromptClick\(lockPrompt\)/);
    assert.match(lists, /if \(!next\.submit \|\| form\.id == null\) return;/);
    assert.match(lists, /listItemLockAccess/);
    assert.doesNotMatch(lists, /canLockListItems\(me\)/);
    assert.match(server, /listItemLockAccess[\s\S]*authMiddleware/);
    assert.match(server, /setTabItemLock[\s\S]*authMiddleware/);
    assert.match(server, /select label, rank from shop_roles/);
    assert.match(server, /canLockListItems\(actor\)/);
    assert.match(server, /readListLockActor/);
    assert.doesNotMatch(server, /role === "chief_estimator"|role === "admin"|role === "owner"/);
    assert.doesNotMatch(`${lists}\n${server}`, /BOSS/);
  });
});

describe("import success", () => {
  it("names the committed assembly count", () => {
    assert.equal(importCommittedText(370), "Imported. 370 assemblies committed.");
    assert.equal(importCommittedText(1), "Imported. 1 assembly committed.");
  });
});
