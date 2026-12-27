import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addOfficeShowsTimeZone,
  jobOfficeChipLabel,
  jobOfficeChipText,
  jobOfficeMenuItems,
  jobOfficeMenuLabel,
  myJobChipCopy,
  officeShortCodeOk,
  type JobOfficeRow,
} from "./job-header.ts";

const root = join(import.meta.dirname, "..", "..");

const main: JobOfficeRow = {
  id: 1,
  name: "Main office",
  code: "MAIN",
  isMain: true,
  active: true,
  timeZone: "America/New_York",
};
const lex: JobOfficeRow = {
  id: 2,
  name: "Lexington",
  code: "LEX",
  isMain: false,
  active: true,
  timeZone: "America/Chicago",
};
const old: JobOfficeRow = {
  id: 3,
  name: "Old yard",
  code: null,
  isMain: false,
  active: false,
  timeZone: "America/New_York",
};

describe("job header office menu", () => {
  it("names a main office once, and keeps the short code", () => {
    assert.equal(jobOfficeChipLabel(main), "MAIN · Main office");
    assert.equal(jobOfficeMenuLabel(main), "MAIN · Main office");
    assert.equal(jobOfficeMenuLabel({ ...main, code: null }), "Main office");
    assert.equal(jobOfficeMenuLabel(lex), "LEX · Lexington");
    assert.equal(jobOfficeMenuLabel({ ...lex, isMain: true }), "LEX · Lexington · Main");
    assert.equal(jobOfficeMenuLabel(old), "Old yard · archived");
    assert.equal(jobOfficeChipText([main, lex, old], 1), "MAIN · Main office");
    assert.equal(jobOfficeChipText([], null), "No office");
    assert.equal(jobOfficeChipText([], 9, { name: "Main office", code: "MAIN" }), "MAIN · Main office");
  });

  it("lists every defined office, including an archived one, and hides Add office unless this person manages offices", () => {
    const owner = jobOfficeMenuItems({ offices: [main, lex, old], currentId: 1, canManage: true });
    assert.deepEqual(
      owner.map((item) => item.id),
      ["office-1", "office-2", "office-3", "office-none", "office-add"],
    );
    assert.equal(owner.find((item) => item.id === "office-1")?.current, true);
    assert.equal(owner.find((item) => item.id === "office-3")?.selectable, false);
    assert.equal(owner.find((item) => item.id === "office-add")?.hidden, false);
    assert.equal(owner.find((item) => item.id === "office-add")?.label, "Add office…");

    const viewer = jobOfficeMenuItems({ offices: [main, old], currentId: 3, canManage: false });
    assert.equal(viewer.find((item) => item.id === "office-add")?.hidden, true);
    assert.equal(viewer.find((item) => item.id === "office-3")?.selectable, true);
    assert.equal(viewer.find((item) => item.id === "office-1")?.selectable, true);
    assert.equal(viewer.filter((item) => item.kind === "office").length, 2);
  });

  it("asks for a time zone only when an office already has one, and checks the short code", () => {
    assert.equal(addOfficeShowsTimeZone([main]), true);
    assert.equal(addOfficeShowsTimeZone([{ timeZone: "  " }, { timeZone: "" }]), false);
    assert.equal(addOfficeShowsTimeZone([]), false);
    assert.equal(officeShortCodeOk(""), true);
    assert.equal(officeShortCodeOk("LEX-1"), true);
    assert.equal(officeShortCodeOk("no spaces"), false);
    assert.equal(officeShortCodeOk("12345678901"), false);
  });

  it("the My job chip is a toggle with an accessible name and a tooltip", () => {
    assert.deepEqual(myJobChipCopy(true), {
      label: "My job",
      ariaLabel: "Remove from my jobs",
      title: "Remove from my jobs",
      pressed: true,
    });
    assert.deepEqual(myJobChipCopy(false), {
      label: "My job",
      ariaLabel: "Add to my jobs",
      title: "Add to my jobs",
      pressed: false,
    });
  });

  it("the job screen uses the chip and the office menu, and still saves through the existing calls", () => {
    const field = readFileSync(join(root, "src/routes/field.index.tsx"), "utf8");
    const picker = readFileSync(join(root, "src/components/job-header.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/office-locations.ts"), "utf8");
    assert.match(field, /<MyJobChip/);
    assert.match(field, /onToggle=\{\(\) => pin\.mutate\(!selected\.mine\)\}/);
    assert.match(field, /setMyJob\(\{ data: \{ jobId: selectedId!, on \} \}\)/);
    assert.match(picker, /data-testid="my-job-chip"/);
    assert.match(picker, /aria-pressed=\{copy\.pressed\}/);
    assert.match(picker, /aria-label=\{copy\.ariaLabel\}/);
    assert.match(picker, /title=\{copy\.title\}/);
    assert.match(picker, /type="button"/);
    assert.doesNotMatch(field, /<Button[\s\S]*Remove from my jobs/);
    assert.doesNotMatch(field, /OfficeSelect|officeChoices|<select/);
    assert.match(field, /data-testid="job-office-editor"/);
    assert.match(field, /listOfficeLocations\(\)/);
    assert.match(field, /officesQ\.data\?\.offices/);
    assert.match(field, /setJobOffice\(\{ data: \{ jobId: job\.id, officeId: next \} \}\)/);
    assert.match(field, /canManage=\{Boolean\(officesQ\.data\?\.canEdit\)\}/);

    assert.match(picker, /ContextMenu/);
    assert.match(picker, /Dialog/);
    assert.match(picker, /jobOfficeMenuItems/);
    assert.match(picker, /createOfficeLocation/);
    assert.match(picker, /hidden: item\.hidden/);
    assert.match(picker, /data-testid="add-office-dialog"/);
    assert.match(picker, /addOfficeShowsTimeZone/);
    assert.match(picker, /TimeZoneSelect/);
    assert.doesNotMatch(picker, /<select|OfficeSelect|officeChoices/);

    const create = server.slice(server.indexOf("export const createOfficeLocation"));
    assert.match(create, /\.middleware\(\[authMiddleware\]\)/);
    assert.match(create, /createOfficeFor/);
  });
});
