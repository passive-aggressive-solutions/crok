import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { proposalSectionSchedule } from "./estimate-sections-core.ts";
import { computeTotals } from "./totals.ts";
import {
  parseRevisionSnapshot,
  proposalFromSnapshot,
  revisionHistoryRef,
  revisionPrintSearch,
  revisionPrintTarget,
  revisionSnapshotOf,
} from "./revision-proposal-core.ts";
import type { EstimateSection } from "./estimate-sections-core.ts";
import type { Job, LineItem } from "./types.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function line(over: Partial<LineItem> = {}): LineItem {
  return {
    id: 50,
    projectId: 1,
    section: "Labor",
    partNumber: "LIVE",
    description: "Live line",
    qty: 5,
    unit: "ea",
    unitCost: 100,
    sortOrder: 0,
    ...over,
  };
}

function job(): Job {
  return {
    id: 1,
    isTest: false,
    year: 2026,
    seq: 1,
    number: "000001-2026",
    name: "Live name",
    client: "Live client",
    description: "Live scope",
    overheadPct: 0.1,
    profitPct: 0.1,
    taxPct: 0.0825,
    taxExempt: false,
    businessPct: 0.05,
    businessTabs: ["Labor"],
    printShowParts: true,
    printShowNotes: true,
    printShowSigs: true,
    printValidDays: 30,
    termsId: 4,
    printLogoId: 9,
    createdAt: "2026-03-01T12:00:00.000Z",
    status: "estimate",
    jobStart: null,
    jobFinish: null,
    pmOwner: "Pat",
    pmNotes: "Live notes",
    proposalShow: "itemized",
    items: [line()],
    changes: [
      {
        id: 7,
        projectId: 1,
        number: "CO-1",
        title: "Later",
        amount: 500,
        status: "open",
        notes: "",
        createdAt: "2026-04-01T00:00:00.000Z",
        isTest: false,
      },
    ],
    schedule: [],
    attachments: [],
    totals: {
      direct: 500,
      business: 25,
      overhead: 52.5,
      profit: 57.75,
      tax: 52.41,
      baseline: 687.66,
      changes: 500,
      revised: 1187.66,
      byGroup: { Labor: 500 },
      partsLabor: 500,
    },
  };
}

const published = {
  items: [
    {
      section: "Material",
      partNumber: "OLD",
      description: "Published line",
      qty: 2,
      unit: "ft",
      unitCost: 25,
      partListId: null,
    },
  ],
  overheadPct: 0,
  profitPct: 0,
  taxPct: 0,
  taxExempt: true,
  businessPct: 0,
  businessTabs: [],
  printShowParts: false,
  printShowNotes: false,
  printShowSigs: false,
  printValidDays: 14,
  termsId: 11,
};

describe("revision snapshot", () => {
  it("parses a stored snapshot and rejects anything that is not one", () => {
    const snap = parseRevisionSnapshot(JSON.stringify(published));
    assert.ok(snap);
    assert.equal(snap.items[0]?.description, "Published line");
    assert.equal(snap.items[0]?.qty, 2);
    assert.equal(snap.printShowParts, false);
    assert.equal(snap.termsId, 11);
    assert.equal(snap.printValidDays, 14);
    assert.deepEqual(snap.sections, []);
    const empty = parseRevisionSnapshot('{"items":[]}');
    assert.ok(empty);
    assert.equal(empty.items.length, 0);
    for (const bad of ["", "{", "{}", "[]", "null", '{"items":null}', '{"overheadPct":0.1}']) {
      assert.equal(parseRevisionSnapshot(bad), null, bad);
    }
  });

  it("prints the saved lines and markups, not the live estimate", () => {
    const live = job();
    const snap = parseRevisionSnapshot(published);
    assert.ok(snap);
    const view = proposalFromSnapshot(live, snap);
    assert.notEqual(view, live);
    assert.notEqual(view.items, live.items);
    assert.equal(view.items.length, 1);
    assert.equal(view.items[0]?.description, "Published line");
    assert.equal(view.items[0]?.partNumber, "OLD");
    assert.equal(view.items[0]?.qty, 2);
    assert.equal(view.items[0]?.unitCost, 25);
    assert.notEqual(view.items[0]?.id, live.items[0]?.id);
    assert.equal(view.printShowParts, false);
    assert.equal(view.printShowNotes, false);
    assert.equal(view.printShowSigs, false);
    assert.equal(view.printValidDays, 14);
    assert.equal(view.termsId, 11);
    assert.equal(view.taxExempt, true);
    assert.equal(view.overheadPct, 0);
    assert.equal(view.changes.length, 0);
    assert.equal(view.totals.baseline, 50);
    assert.equal(view.totals.overhead, 0);
    assert.equal(view.totals.revised, 50);
    assert.deepEqual(view.totals, computeTotals(view, view.items, []));
    assert.equal(view.number, live.number);
    assert.equal(view.name, "Live name");
    assert.equal(view.client, "Live client");
    assert.equal(view.description, "Live scope");
    assert.equal(view.printLogoId, 9);
    assert.equal(live.items[0]?.qty, 5);
    assert.equal(live.items[0]?.description, "Live line");
    assert.equal(live.overheadPct, 0.1);
    assert.equal(live.termsId, 4);
    assert.equal(live.changes.length, 1);
    assert.equal(live.totals.baseline, 687.66);
  });

  it("proposal output has no schedule rows", () => {
    const live = job();
    live.schedule = [
      {
        id: 3,
        projectId: live.id,
        name: "Onsite",
        startOn: "2026-04-01",
        finishOn: "2026-04-04",
        pct: 25,
        notes: "crew",
        estimateSectionId: 9,
      },
    ];
    const snap = parseRevisionSnapshot(published);
    assert.ok(snap);
    const view = proposalFromSnapshot(live, snap);
    assert.deepEqual(view.schedule, []);
    assert.equal(live.schedule.length, 1);
    assert.equal(live.schedule[0]?.name, "Onsite");
    assert.equal(live.schedule[0]?.estimateSectionId, 9);
    assert.match(read("src/lib/revision-proposal-core.ts"), /schedule: \[\]/);
    const doc = read("src/components/proposal-doc.tsx");
    assert.doesNotMatch(doc, /job\.schedule/);
  });

  it("an older snapshot without hours does not pick up the live rates or hours", () => {
    const live = job();
    live.laborBasis = "hours";
    live.hourRates = { eng: 999, shop: 50, field: 25, engOt: 10, suDbOt: 10, sb: 10, sbOt: 10, wire: 10 };
    live.items = [line({ engHours: 4, engOtHours: 3, shopHours: 2, suDbHours: 1, shopWireHours: 6 })];
    const snap = parseRevisionSnapshot(published);
    assert.ok(snap);
    assert.equal(snap.hourRates, undefined);
    assert.equal(snap.items[0]?.engHours, undefined);
    const view = proposalFromSnapshot(live, snap);
    assert.equal(view.items[0]?.engHours, 0);
    assert.equal(view.items[0]?.shopHours, 0);
    assert.equal(view.items[0]?.shopWireHours, 0);
    assert.equal(view.hourRates?.eng, 0);
    assert.equal(view.hourRates?.wire, 0);
    assert.equal(view.items[0]?.unitCost, 25);
    assert.equal(view.totals.partsLabor, 50);
    assert.equal(view.totals.baseline, 50);
    assert.equal(live.items[0]?.engHours, 4);
    assert.equal(live.hourRates?.eng, 999);
  });

  it("an empty snapshot does not fall back to the live lines", () => {
    const snap = parseRevisionSnapshot('{"items":[]}');
    assert.ok(snap);
    const view = proposalFromSnapshot(job(), snap);
    assert.equal(view.items.length, 0);
    assert.equal(view.totals.baseline, 0);
  });

  it("a later revision's prices stay on that revision", () => {
    const first = parseRevisionSnapshot(published);
    const second = parseRevisionSnapshot({
      ...published,
      items: [{ ...published.items[0], description: "Rev 2 line", qty: 4, unitCost: 10 }],
      overheadPct: 0.1,
    });
    assert.ok(first && second);
    const live = job();
    const a = proposalFromSnapshot(live, first);
    const b = proposalFromSnapshot(live, second);
    assert.equal(a.items[0]?.description, "Published line");
    assert.equal(b.items[0]?.description, "Rev 2 line");
    assert.equal(a.totals.baseline, 50);
    assert.equal(b.totals.baseline, 44);
    assert.notEqual(a.totals.baseline, b.totals.baseline);
  });
});

describe("published by-section print", () => {
  const panel: EstimateSection = {
    id: 7,
    projectId: 1,
    name: "VL B-107",
    sortOrder: 0,
    isDefault: false,
    description: "Feeders and gear for this room.",
  };
  const gear: EstimateSection = {
    id: 8,
    projectId: 1,
    name: "Gear room",
    sortOrder: 1,
    isDefault: false,
    description: "",
  };
  const spare: EstimateSection = {
    id: 9,
    projectId: 1,
    name: "Spare",
    sortOrder: 2,
    isDefault: false,
    description: "Nothing on this section.",
  };

  function sectionJob(): Job {
    const live = job();
    live.proposalShow = "section";
    live.businessPct = 0;
    live.businessTabs = [];
    live.pmNotes = "";
    live.sections = [
      { id: 1, projectId: 1, name: "Labor", sortOrder: 0, isDefault: true, description: "Live crew note." },
      { id: 2, projectId: 1, name: "Material", sortOrder: 1, isDefault: false, description: "Live material note." },
    ];
    live.items = [
      line({ id: 1, section: "Material", description: "Copper lug", qty: 2, unit: "ea", unitCost: 40, estimateSectionId: 7, estimateSectionName: "VL B-107" }),
      line({ id: 2, section: "Labor", description: "Journeyman", qty: 4, unit: "hr", unitCost: 15, estimateSectionId: 7, estimateSectionName: "VL B-107" }),
      line({ id: 3, section: "Labor", description: "Pull wire", qty: 1, unit: "hr", unitCost: 25, estimateSectionId: 8, estimateSectionName: "Gear room" }),
    ];
    return live;
  }

  it("stores the section name and blurb on the snapshot, not the line description", () => {
    const live = sectionJob();
    live.sections = [panel, gear, spare];
    live.items = live.items.map((item) => ({ ...item, projectId: live.id }));
    const snap = parseRevisionSnapshot(revisionSnapshotOf(live));
    assert.ok(snap);
    assert.equal(snap.items[0]?.estimateSectionName, "VL B-107");
    assert.equal(snap.items[0]?.description, "Copper lug");
    assert.deepEqual(
      snap.sections.map((section) => [section.name, section.description]),
      [
        ["VL B-107", "Feeders and gear for this room."],
        ["Gear room", ""],
        ["Spare", "Nothing on this section."],
      ],
    );
    const view = proposalFromSnapshot(job(), snap);
    assert.deepEqual(view.sections?.map((section) => section.name), ["VL B-107", "Gear room", "Spare"]);
    assert.equal(view.sections?.[0]?.description, "Feeders and gear for this room.");
    const rows = proposalSectionSchedule(view.items, view.sections ?? []);
    assert.deepEqual(rows.map((row) => row.name), ["VL B-107", "Gear room"]);
    assert.equal(rows[0]?.description, "Feeders and gear for this room.");
    assert.equal(rows[0]?.amount, 140);
    assert.equal(rows[1]?.description, "");
    assert.equal(rows[1]?.amount, 25);
    assert.equal(rows.some((row) => row.name === "Labor" || row.name === "Material" || row.name === "Spare"), false);
  });

  it("groups a snapshot by the names on its lines when the section list is missing", () => {
    const snap = parseRevisionSnapshot({
      ...published,
      items: [
        { section: "Material", description: "Copper lug", qty: 2, unit: "ea", unitCost: 40, estimateSectionId: 7, estimateSectionName: "VL B-107" },
        { section: "Labor", description: "Journeyman", qty: 4, unit: "hr", unitCost: 15, estimateSectionId: 7, estimateSectionName: "VL B-107" },
      ],
    });
    assert.ok(snap);
    assert.deepEqual(snap.sections, []);
    const live = job();
    live.proposalShow = "section";
    live.sections = [
      { id: 1, projectId: 1, name: "Labor", sortOrder: 0, isDefault: true },
      { id: 2, projectId: 1, name: "Material", sortOrder: 1, isDefault: false },
    ];
    const view = proposalFromSnapshot(live, snap);
    const rows = proposalSectionSchedule(view.items, view.sections ?? []);
    assert.deepEqual(rows, [{ name: "VL B-107", description: "", amount: 140, sectionId: 7 }]);
    assert.equal(view.sections?.some((section) => section.name === "Labor" || section.name === "Material"), false);
  });

  it("an older snapshot without section names does not print Labor and Material groups", () => {
    const snap = parseRevisionSnapshot(published);
    assert.ok(snap);
    const live = job();
    live.proposalShow = "section";
    live.sections = [
      { id: 1, projectId: 1, name: "Labor", sortOrder: 0, isDefault: true },
      { id: 2, projectId: 1, name: "Material", sortOrder: 1, isDefault: false },
    ];
    const view = proposalFromSnapshot(live, snap);
    assert.deepEqual(proposalSectionSchedule(view.items, view.sections ?? []), []);
    assert.equal(view.items.length, 1);
    assert.equal(view.items[0]?.description, "Published line");
  });

  it("the by-section schedule prints the description and one total, and itemized and lump stay", () => {
    const doc = read("src/components/proposal-doc.tsx");
    const sectionAt = doc.indexOf('proposalShow === "section"');
    const itemizedAt = doc.indexOf("groups.length > 0");
    assert.ok(sectionAt > 0 && itemizedAt > sectionAt);
    const section = doc.slice(sectionAt, itemizedAt);
    assert.match(section, /data-testid="proposal-by-section"/);
    assert.match(section, /data-testid="proposal-section-name"/);
    assert.match(section, /stripWrappingQuotes\(row\.description\)/);
    assert.match(section, /blurb \?/);
    assert.match(section, /data-testid="proposal-section-description"/);
    assert.match(section, /data-testid="proposal-section-total"/);
    assert.match(section, /formatMoney\(row\.amount\)/);
    assert.doesNotMatch(section, /LineRow|pp-line|pp-grp-count|PROPOSAL_COLUMN_LABEL|Material|Labor/);
    const itemized = doc.slice(itemizedAt, doc.indexOf('className="pp-close"'));
    assert.match(itemized, /<LineRow/);
    assert.match(itemized, /proposalShow === "itemized"/);
    assert.match(doc, /proposalShow === "lump"/);
    assert.match(doc, /Lump sum\. The price is the proposal total below\./);
    assert.match(doc, /proposalSectionSchedule\(job\.items, job\.sections/);
    const rows = proposalSectionSchedule(sectionJob().items, [panel, gear, spare]);
    assert.deepEqual(
      rows.map((row) => [row.name, row.description, row.amount]),
      [
        ["VL B-107", "Feeders and gear for this room.", 140],
        ["Gear room", "", 25],
      ],
    );
  });
});

describe("revision print search", () => {
  it("opens a named revision and ignores a print flag", () => {
    assert.deepEqual(revisionPrintSearch({}), {});
    assert.deepEqual(revisionPrintSearch({ rev: "2" }), { rev: 2 });
    assert.deepEqual(revisionPrintSearch({ rev: "2", print: "1" }), { rev: 2 });
    assert.deepEqual(revisionPrintSearch({ rev: 3, print: true }), { rev: 3 });
    assert.deepEqual(revisionPrintSearch({ print: "1" }), {});
    assert.deepEqual(revisionPrintSearch({ rev: "0", print: "1" }), {});
    assert.deepEqual(revisionPrintSearch({ rev: "2.5" }), {});
    assert.deepEqual(revisionPrintSearch({ rev: "-1" }), {});
    assert.deepEqual(revisionPrintSearch({ rev: "100001" }), {});
    assert.deepEqual(revisionPrintSearch({ rev: "2", print: "false" }), { rev: 2 });
    assert.deepEqual(revisionPrintSearch({ rev: "2", print: "true" }), { rev: 2 });
    assert.equal("print" in revisionPrintSearch({ rev: "2", print: "1" }), false);
    assert.deepEqual(revisionPrintTarget("000001-2026", 2), {
      to: "/print/$ref",
      params: { ref: "000001-2026" },
      search: { rev: 2 },
    });
    assert.equal("print" in revisionPrintTarget("000001-2026", 2).search, false);
  });

  it("prints an estimate's own revisions, and a job prints the source estimate", () => {
    assert.equal(revisionHistoryRef({ number: "E-10", status: "estimate" }), "E-10");
    assert.equal(revisionHistoryRef({ number: "E-10", status: "estimate", estimateNumber: "E-10" }), "E-10");
    assert.equal(revisionHistoryRef({ number: "E-10" }), "E-10");
    assert.equal(
      revisionHistoryRef({ number: "000050-2026", status: "won", estimateNumber: "E-10" }),
      "E-10",
    );
    assert.equal(
      revisionHistoryRef({ number: "000050-2026", status: "active", estimateNumber: "E-10" }),
      "E-10",
    );
    assert.equal(
      revisionHistoryRef({ number: "000050-2026", status: "closed", estimateNumber: "E-10" }),
      "E-10",
    );
    assert.equal(revisionHistoryRef({ number: "000050-2026", status: "active" }), "000050-2026");
    assert.equal(
      revisionHistoryRef({ number: "000050-2026", status: "won", estimateNumber: "000050-2026" }),
      "000050-2026",
    );
    assert.deepEqual(revisionPrintTarget(revisionHistoryRef({ number: "E-10", status: "estimate" }), 1), {
      to: "/print/$ref",
      params: { ref: "E-10" },
      search: { rev: 1 },
    });
    assert.deepEqual(
      revisionPrintTarget(revisionHistoryRef({ number: "000050-2026", status: "won", estimateNumber: "E-10" }), 2),
      { to: "/print/$ref", params: { ref: "E-10" }, search: { rev: 2 } },
    );
  });
});

describe("revision preview wiring", () => {
  it("each revision row opens that snapshot, and the estimate header does not print it", () => {
    const panel = read("src/components/revisions-panel.tsx");
    const row = panel.slice(panel.indexOf("revs.map((r) => ("), panel.indexOf("</ul>"));
    assert.match(row, /data-testid="view-revision"/);
    assert.match(row, /View \/ Print/);
    assert.doesNotMatch(row, /data-testid="print-revision"/);
    assert.match(row, /revisionPrintTarget\(historyRef, r\.rev\);/);
    assert.doesNotMatch(row, /revisionPrintTarget\(job\.number, r\.rev/);
    assert.doesNotMatch(row, /revisionPrintTarget\(historyRef, r\.rev, true\)/);
    assert.match(panel, /const historyRef = revisionHistoryRef\(job\)/);
    assert.match(panel, /listRevisions\(\{ data: \{ ref: historyRef \} \}\)/);
    assert.match(row, /aria-label=\{`View \/ Print revision \$\{r\.rev\}`\}/);
    assert.doesNotMatch(row, /aria-label=\{`Print revision \$\{r\.rev\}`\}/);
    assert.doesNotMatch(panel, /patchJob|readRevisionProposal|update estimate_revisions/);

    const estimate = read("src/routes/jobs.$ref.tsx");
    assert.doesNotMatch(estimate, /PrintButton/);
    assert.doesNotMatch(estimate, /estimate-print/);
    assert.doesNotMatch(estimate, /estimatePrintTarget/);
    assert.match(estimate, /BidLockNote/);

    const draft = read("src/components/new-estimate.tsx");
    const at = draft.indexOf('testId="estimate-print"');
    assert.ok(at > 0, "src/components/new-estimate.tsx");
    const btn = draft.slice(at, at + 360);
    assert.match(btn, /estimatePrintTarget\(job\.number\)/);
    assert.doesNotMatch(btn, /revisionPrintTarget|search:/);
  });

  it("the print layout reads that revision on the server and never edits it", () => {
    const page = read("src/routes/print.$ref.tsx");
    assert.match(page, /revisionPrintSearch/);
    assert.match(page, /readRevisionProposal\(\{ data: \{ ref, rev \} \}\)/);
    assert.match(page, /queryKey: \["revision-proposal", ref, rev\]/);
    assert.match(page, /enabled: Boolean\(user\) && !showingSnapshot/);
    assert.match(page, /enabled: Boolean\(user\) && showingSnapshot/);
    assert.match(page, /enabled: Boolean\(user && job\?\.status === "estimate"\) && !showingSnapshot/);
    assert.match(page, /const job = showingSnapshot \? snapQ\.data\?\.job : liveQ\.data/);
    assert.match(page, /const shownRev = showingSnapshot \? \(snapQ\.data\?\.rev \?\? null\) : latestRev/);
    assert.match(page, /revQ\.data\?\.reduce\(\(m, r\) => Math\.max\(m, r\.rev\), 0\)/);
    assert.match(page, /revision=\{shownRev\}/);
    assert.match(page, /data-testid=\{showingSnapshot \? "revision-preview" : undefined\}/);
    assert.match(page, /data-readonly=\{showingSnapshot \? "true" : undefined\}/);
    assert.match(page, /Could not open that revision/);
    assert.doesNotMatch(page, /· read-only/);
    assert.doesNotMatch(page, /— proposal/);
    assert.match(page, /data-rev=\{showingSnapshot && shownRev != null \? String\(shownRev\) : undefined\}/);
    assert.ok(page.indexOf("snapQ.isError") < page.indexOf("<ProposalDoc"));
    assert.doesNotMatch(page, /patchJob|publishRevision|createRevision|<input|<textarea/);
    assert.match(page, /termsShownOnEstimate/);
    assert.match(page, /logoShownOnEstimate/);
    assert.match(page, /logo\?\.src/);
    assert.match(page, /function savePdf\(\)/);
    assert.match(page, /window\.print\(\)/);
    assert.match(page, /noteProposalPrinted\(\{ data: \{ ref: job!\.number \} \}\)/);
    assert.match(page, /aria-label="Print"/);
    assert.match(page, /title="Print"/);
    assert.match(page, /aria-label="Close"/);
    assert.match(page, /title="Close"/);
    assert.match(page, /<Printer /);
    assert.match(page, /<X /);
    assert.match(page, /disabled=\{!allReady\}/);
    assert.match(page, /aria-busy=\{!allReady\}/);
    assert.match(page, /onClick=\{closePreview\}/);
    assert.match(page, /if \(e\.key !== "Escape"\) return;\s*closePreview\(\)/);
    assert.doesNotMatch(page, />\s*Print\s*</);
    assert.doesNotMatch(page, />\s*Close\s*</);
    assert.doesNotMatch(page, /search\.print|autoPrinted/);

    const field = read("src/routes/field.index.tsx");
    assert.match(field, /search=\{selected\.sourceRev > 0 \? \{ rev: selected\.sourceRev \} : \{\}\}/);

    const server = read("src/lib/revisions.ts");
    const start = server.indexOf("export const readRevisionProposal");
    assert.ok(start > 0);
    const handler = server.slice(start);
    assert.match(handler, /createServerFn\(\{ method: "GET" \}\)/);
    assert.match(handler, /\.middleware\(\[jobViewMiddleware\]\)/);
    assert.match(handler, /ref: z\.string\(\)\.min\(1\)\.max\(80\)/);
    assert.match(handler, /rev: z\.number\(\)\.int\(\)\.positive\(\)/);
    assert.match(handler, /getJob\(\{ data: \{ ref: data\.ref \} \}\)/);
    assert.match(handler, /revisionSourceJob\(opened\)/);
    assert.match(handler, /where project_id = \$\{job\.id\} and rev = \$\{data\.rev\}/);
    assert.match(handler, /if \(!snap\) throw new Error\("Revision snapshot is unreadable"\)/);
    assert.match(handler, /job: proposalFromSnapshot\(job, snap\)/);
    assert.doesNotMatch(handler, /\b(insert|update|delete|patchJob)\b/i);
    assert.doesNotMatch(handler.slice(0, handler.indexOf(".handler")), /snapshot|shopId|userId/);
    assert.doesNotMatch(server, /from estimate_revisions\s+where project_id = \$\{job\.id\} and user_id/);
  });
});
