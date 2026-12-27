import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  ESTIMATE_DESK_TABS,
  closeMaterialSlicerTab,
  estimateDeskSearch,
  estimateDeskTab,
  materialSlicerReturnTab,
  selectEstimateDeskTab,
  type EstimateDeskTab,
} from "./estimate-desk-tabs.ts";

const root = join(import.meta.dirname, "..", "..");

describe("estimate desk tabs", () => {
  it("lists Job info through Builder after Estimate and Contract review", () => {
    assert.deepEqual(
      ESTIMATE_DESK_TABS.map((tab) => tab.label),
      [
        "Estimate",
        "Contract review",
        "Info",
        "Schedule",
        "Markup",
        "Project costs",
        "Field costs",
        "Cost",
        "Material Slicer",
        "Builder",
      ],
    );
    assert.equal(ESTIMATE_DESK_TABS.at(-1)?.id, "builder");
    assert.equal(ESTIMATE_DESK_TABS.at(-2)?.id, "material-slicer");
    assert.equal(ESTIMATE_DESK_TABS[0]?.id, "estimate");
    for (const tab of ESTIMATE_DESK_TABS) {
      assert.equal(tab.label.includes("\n"), false);
      assert.ok(tab.label.length <= 16, tab.label);
    }
  });

  it("keeps the open tab in ?tab= and leaves Estimate off the URL", () => {
    assert.deepEqual(estimateDeskSearch(undefined), {});
    assert.deepEqual(estimateDeskSearch(""), {});
    assert.deepEqual(estimateDeskSearch("estimate"), {});
    assert.deepEqual(estimateDeskSearch("nope"), {});
    assert.equal(estimateDeskTab("nope"), "estimate");
    assert.equal(estimateDeskTab(null), "estimate");
    for (const tab of ESTIMATE_DESK_TABS) {
      if (tab.id === "estimate") continue;
      assert.deepEqual(estimateDeskSearch(tab.id), { tab: tab.id });
      assert.equal(estimateDeskTab(tab.id), tab.id);
    }
    assert.deepEqual(estimateDeskSearch("review"), { tab: "review" });
  });

  it("renders one nowrap row and a panel for each tab", () => {
    const page = readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8");
    const tabs = readFileSync(join(root, "src/components/estimate-desk-tabs.tsx"), "utf8");
    const lines = readFileSync(join(root, "src/components/line-items.tsx"), "utf8");
    const pop = readFileSync(join(root, "src/components/material-summary-popout.tsx"), "utf8");
    const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");
    assert.match(tabs, /ESTIMATE_DESK_TABS\.map/);
    assert.match(tabs, /role="tablist"/);
    assert.match(tabs, /flex-nowrap/);
    assert.match(tabs, /overflow-x-auto/);
    assert.match(tabs, /overflow-y-hidden/);
    assert.match(tabs, /whitespace-nowrap/);
    assert.match(tabs, /shrink-0/);
    assert.doesNotMatch(tabs, /flex-wrap/);
    assert.match(page, /estimateDeskSearch\(search\.tab\)/);
    assert.match(page, /searchTab \?\? "estimate"/);
    assert.match(page, /search: estimateDeskSearch\(next\.tab\)/);
    assert.match(page, /selectEstimateDeskTab/);
    assert.match(page, /closeMaterialSlicerTab/);
    assert.match(page, /replace: true/);
    assert.match(page, /createFileRoute\("\/jobs\/\$ref"\)/);
    assert.doesNotMatch(page, /localStorage/);
    assert.doesNotMatch(page, /Estimate Details/);
    assert.doesNotMatch(page, /Material summary/);
    assert.match(page, /mb-3 min-w-0 max-w-full/);
    assert.match(shell, /id="estimate-tabs-host" data-testid="estimate-tabs-host" className="min-w-0 max-w-full empty:hidden"/);
    for (const tab of ESTIMATE_DESK_TABS) {
      assert.match(page, new RegExp(`id="estimate-panel-${tab.id}"`));
    }
    assert.match(lines, /Material Slicer/);
    assert.match(lines, /Filter Material Slicer/);
    assert.match(lines, /data-testid="material-summary-popout"/);
    assert.match(lines, />\s*Pop out\s*</);
    assert.match(lines, /pane === "summary" \? "overflow-x-auto" : "max-h-64 overflow-auto"/);
    assert.match(lines, /materialSlicerLines\(job\)/);
    assert.match(pop, /aria-label="Material Slicer"/);
    assert.match(pop, />Material Slicer</);
    assert.match(pop, /officeKeepMode/);
    assert.match(pop, /paneOverlayStyle/);
    assert.match(pop, /data-material-slicer-place/);
    assert.match(pop, /data-testid="material-slicer-close"/);
    assert.doesNotMatch(`${lines}\n${pop}`, /Material summary/);
    const panel = page.slice(page.indexOf('id="estimate-panel-material-slicer"'), page.indexOf('id="estimate-panel-builder"'));
    assert.match(panel, /tab === "material-slicer" \? <MaterialSlicerTab/);
    assert.doesNotMatch(panel, /pane="summary"/);
    assert.doesNotMatch(panel, /Pop out/);
    const tabFile = readFileSync(join(root, "src/components/material-slicer-tab.tsx"), "utf8");
    assert.match(tabFile, /useScreen\(120\)/);
    assert.match(tabFile, /mode\("COST"\) === "show"/);
    assert.match(tabFile, /<MaterialSummaryPopout/);
  });

  it("opens the pop-out when Material Slicer is selected and returns to the previous tab on close", () => {
    const desk = (tab: EstimateDeskTab) => ({ tab, prior: null as EstimateDeskTab | null, open: false });
    const fromSchedule = selectEstimateDeskTab(desk("schedule"), "material-slicer");
    assert.equal(fromSchedule.open, true);
    assert.equal(fromSchedule.tab, "material-slicer");
    assert.equal(fromSchedule.prior, "schedule");
    const back = closeMaterialSlicerTab(fromSchedule);
    assert.equal(back.open, false);
    assert.equal(back.tab, "schedule");
    assert.equal(back.prior, null);

    const again = selectEstimateDeskTab(fromSchedule, "material-slicer");
    assert.equal(again.prior, "schedule");
    assert.equal(again.open, true);

    const left = selectEstimateDeskTab(fromSchedule, "cost");
    assert.equal(left.tab, "cost");
    assert.equal(left.open, false);
    assert.equal(left.prior, null);

    const direct = closeMaterialSlicerTab({ tab: "material-slicer", prior: null, open: true });
    assert.equal(direct.tab, "estimate");
    assert.equal(direct.open, false);
    assert.equal(materialSlicerReturnTab("material-slicer"), "estimate");
    assert.equal(materialSlicerReturnTab(undefined), "estimate");

    for (const tab of ESTIMATE_DESK_TABS) {
      if (tab.id === "material-slicer") continue;
      const opened = selectEstimateDeskTab(desk(tab.id), "material-slicer");
      assert.equal(opened.open, true);
      assert.equal(closeMaterialSlicerTab(opened).tab, tab.id);
    }
  });
});
