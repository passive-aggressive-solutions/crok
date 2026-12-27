import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

/**
 * The job file manager is the Files tab on the Jobs screen.
 * Estimate, Job material, and Purchase requests do not show it.
 * The decision is pure so this can fail without rendering the screen.
 */
describe("job file manager on the Files tab", () => {
  it("shows the file manager only on Files, and keeps the other tabs", async () => {
    const { DEFAULT_JOB_MATERIALS_TAB, JOB_MATERIALS_TABS, jobMaterialsTabLayout, materialsTabForJob, parseJobMaterialsView, showJobFileManager } =
      await import("./job-materials-tab.ts");
    assert.equal(DEFAULT_JOB_MATERIALS_TAB, "estimate");
    assert.deepEqual(
      JOB_MATERIALS_TABS.map((tab) => tab.label),
      ["Files", "Job material", "Estimate", "Purchase requests"],
    );
    assert.deepEqual(jobMaterialsTabLayout(), { start: ["files", "material"], end: ["estimate", "requests"] });
    assert.equal(parseJobMaterialsView("files"), "files");
    assert.equal(parseJobMaterialsView("purchase"), "requests");
    assert.equal(parseJobMaterialsView("jobs"), null);
    assert.equal(parseJobMaterialsView(null), null);
    assert.equal(showJobFileManager("estimate"), false);
    assert.equal(showJobFileManager("material"), false);
    assert.equal(showJobFileManager("requests"), false);
    assert.equal(showJobFileManager("files"), true);
    assert.deepEqual(jobMaterialsTabLayout(true).end, ["estimate", "requests", "financials"]);
    assert.equal(parseJobMaterialsView("financials"), "financials");

    const requests = { jobId: 4, tab: "requests" as const };
    assert.equal(materialsTabForJob(requests, 4), requests, "the same job keeps Purchase requests");
    const material = { jobId: 4, tab: "material" as const };
    assert.equal(materialsTabForJob(material, 4), material, "the same job keeps Job material");
    const files = { jobId: 4, tab: "files" as const };
    assert.equal(materialsTabForJob(files, 4), files, "the same job keeps Files");
    assert.deepEqual(materialsTabForJob(files, 3), { jobId: 3, tab: "estimate" });
    assert.deepEqual(materialsTabForJob(requests, 9), { jobId: 9, tab: "estimate" });
    assert.deepEqual(materialsTabForJob(material, 8), { jobId: 8, tab: "estimate" });
    assert.deepEqual(materialsTabForJob({ jobId: null, tab: "requests" }, 2), {
      jobId: 2,
      tab: "estimate",
    });
    assert.equal(materialsTabForJob({ jobId: null, tab: "material" }, null).tab, "material");
  });

  it("JobsPane puts the file manager on the Files tab only, and the list has no office or status filter", () => {
    const jobs = readFileSync(join(import.meta.dirname, "../routes/field.index.tsx"), "utf8");
    const ui = readFileSync(join(import.meta.dirname, "../components/job-materials.tsx"), "utf8");
    const tabs = readFileSync(join(import.meta.dirname, "../components/job-materials-tabs.tsx"), "utf8");
    const pageAt = jobs.indexOf("function FieldPage");
    const paneAt = jobs.indexOf("function JobsPane");
    const officeAt = jobs.indexOf("function JobOfficeEditor");
    assert.ok(pageAt > 0 && paneAt > pageAt && officeAt > paneAt);
    const fieldPage = jobs.slice(pageAt, jobs.indexOf("function JobListControls"));
    const pane = jobs.slice(paneAt, officeAt);

    assert.match(ui, /export type \{ JobMaterialsTab \}/);
    assert.match(ui, /onTabChange\?: \(tab: JobMaterialsTab\) => void/);
    assert.doesNotMatch(ui, /"estimate" \| "material" \| "requests"/);
    const notify = ui.slice(
      ui.indexOf("const onTabChangeRef"),
      ui.indexOf("const onTabChangeRef") + 280,
    );
    assert.match(
      notify,
      /useEffect\(\(\) => \{\s*onTabChangeRef\.current\?\.\(tab\);\s*\}, \[tab\]\);/,
    );
    assert.match(ui, /visibleTab === "requests"/);
    assert.match(ui, /No purchase requests yet/);
    assert.match(ui, /showJobFileManager\(visibleTab\)/);
    assert.match(ui, /data-testid="job-files-tab"/);
    assert.match(tabs, /JOB_MATERIALS_TABS/);
    assert.match(tabs, /jobMaterialsTabLayout/);
    assert.match(tabs, /data-testid="job-materials-tab-end"/);
    assert.match(tabs, /ml-auto/);
    assert.match(tabs, /Financials/);
    assert.match(ui, /showFinancials/);
    assert.match(ui, /canSeeJobFinancials/);
    assert.match(ui, /initialTab/);
    assert.doesNotMatch(ui, /Estimate \(read-only\)/);
    assert.doesNotMatch(ui, /text-subtle">\{n\}/);

    assert.doesNotMatch(
      fieldPage,
      /showJobFileManager|materialsTabForJob|onTabChange|materialsTab/,
    );
    assert.match(
      jobs,
      /import \{ JobMaterials, type JobMaterialsTab \} from "@\/components\/job-materials"/,
    );
    assert.match(pane, /materialsTabForJob\(/);
    assert.match(pane, /parseJobMaterialsView/);
    assert.match(pane, /initialTab=\{openMaterialsTab\.tab\}/);
    assert.match(pane, /openMaterialsTab !== materialsTab/);
    assert.match(pane, /onTabChange=\{/);
    assert.match(pane, /cur\.jobId === selected\.id && cur\.tab === tab/);
    assert.match(pane, /files=\{/);
    assert.match(pane, /<JobExplorer job=\{detail\.data\} \/>/);
    assert.doesNotMatch(pane, /showJobFileManager\(openMaterialsTab/);
    assert.doesNotMatch(pane, /"estimate" \| "material" \| "requests"/);
    assert.doesNotMatch(jobs, /type Tab =/);

    const controls = jobs.slice(jobs.indexOf("function JobListControls"), paneAt);
    assert.doesNotMatch(controls, /job-office-filter|All offices|All statuses|>Offices<|>Clear</);
    assert.doesNotMatch(pane, /officeId !== "all"/);
    assert.match(controls, /All years/);
    assert.match(controls, /Filter jobs/);
  });
});
