/**
 * Synthetic DXF only. No shop drawing bytes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { CONVERT_MAX_INPUT } from "./dwg-convert.ts";
import { planImport, type SourceFile } from "./import-plan.ts";
import { readTitleDxf } from "./title-block.ts";
import {
  DEFAULT_TITLE_TAGS,
  TITLE_BLOCK_UNAVAILABLE,
  cleanTitleTags,
  fillFromTitleBlock,
  parseTitleBlock,
  publicProperties,
  type TitleTag,
} from "./title-block-core.ts";

function syntheticDxf(): string {
  return [
    "0", "SECTION",
    "2", "HEADER",
    "9", "$ACADVER",
    "1", "AC1027",
    "9", "$CUSTOMPROPERTYTAG",
    "1", "DESCRIPTION",
    "9", "$CUSTOMPROPERTY",
    "1", "From the properties",
    "9", "$CUSTOMPROPERTYTAG",
    "1", "TITLE",
    "9", "$CUSTOMPROPERTY",
    "1", "Prop title",
    "9", "$CUSTOMPROPERTY",
    "1", "JOB=000100-2026",
    "0", "ENDSEC",
    "0", "SECTION",
    "2", "BLOCKS",
    "0", "BLOCK",
    "2", "TITLEBLOCK",
    "0", "ATTDEF",
    "2", "DWG_NO",
    "1", "DEFAULT",
    "0", "ENDBLK",
    "0", "ENDSEC",
    "0", "SECTION",
    "2", "ENTITIES",
    "0", "ATTRIB",
    "2", "DWG_NO",
    "1", "ORPHAN",
    "0", "INSERT",
    "2", "TITLEBLOCK",
    "0", "ATTRIB",
    "2", "DWG_NO",
    "1", "PN-BLOCK",
    "0", "ATTRIB",
    "2", "Title",
    "1", "Block title",
    "0", "ATTRIB",
    "2", "REV",
    "1", "B",
    "0", "ATTRIB",
    "2", "MATL",
    "1", "Steel",
    "0", "SEQEND",
    "0", "ENDSEC",
    "0", "EOF",
    "",
  ].join("\n");
}

const blank = { partNumber: "", title: "", description: "", revision: "", material: "" };

function source(partial: Partial<SourceFile> & Pick<SourceFile, "ordinal" | "filename" | "revision" | "drawingNumber">): SourceFile {
  return {
    relativePath: partial.filename,
    folderPath: "",
    size: 24,
    sha256: `hash-${partial.ordinal}`,
    version: "",
    state: "",
    title: "",
    description: "",
    category: "",
    jobNumber: "",
    createdBy: "",
    checkedIn: "",
    properties: {},
    unsupported: false,
    missing: false,
    headerOk: true,
    detail: "",
    ...partial,
  };
}

describe("title block parser", () => {
  it("reads INSERT ATTRIB tags and leaves the block template out", () => {
    const parsed = parseTitleBlock(syntheticDxf());
    assert.equal(parsed.attributes.DWG_NO, "PN-BLOCK");
    assert.equal(parsed.attributes.TITLE, "Block title");
    assert.equal(parsed.attributes.REV, "B");
    assert.equal(parsed.attributes.MATL, "Steel");
    assert.equal(parsed.attributes.DEFAULT, undefined);
    assert.equal(parsed.properties.DESCRIPTION, "From the properties");
    assert.equal(parsed.properties.TITLE, "Prop title");
    assert.equal(parsed.properties.JOB, "000100-2026");
  });
});

describe("title block fill", () => {
  const tags: TitleTag[] = [...DEFAULT_TITLE_TAGS];

  it("keeps a CSV value and fills the blanks from the title block, then DWG properties", () => {
    const parsed = parseTitleBlock(syntheticDxf());
    const filled = fillFromTitleBlock({
      csv: { ...blank, partNumber: "PN-CSV" },
      attributes: parsed.attributes,
      properties: parsed.properties,
      tags,
      titleBlock: "ok",
    });
    assert.equal(filled.drawingNumber, "PN-CSV");
    assert.equal(filled.sources.partNumber, "csv");
    assert.equal(filled.title, "Block title");
    assert.equal(filled.sources.title, "title");
    assert.equal(filled.description, "From the properties");
    assert.equal(filled.sources.description, "props");
    assert.equal(filled.revision, "B");
    assert.equal(filled.sources.revision, "title");
    assert.equal(filled.material, "Steel");
    assert.equal(filled.sources.material, "title");
    assert.equal(TITLE_BLOCK_UNAVAILABLE, "title block unavailable");
  });

  it("fills every blank field, and a shop map replaces the built-in tags", () => {
    const parsed = parseTitleBlock(syntheticDxf());
    const filled = fillFromTitleBlock({
      csv: blank,
      attributes: parsed.attributes,
      properties: parsed.properties,
      tags,
      titleBlock: "ok",
    });
    assert.equal(filled.drawingNumber, "PN-BLOCK");
    assert.equal(filled.sources.partNumber, "title");
    const onlyTitle = fillFromTitleBlock({
      csv: blank,
      attributes: parsed.attributes,
      properties: parsed.properties,
      tags: [{ tag: "TITLE", field: "title" }],
      titleBlock: "ok",
    });
    assert.equal(onlyTitle.drawingNumber, "");
    assert.equal(onlyTitle.title, "Block title");
    const off = fillFromTitleBlock({
      csv: { ...blank, title: "CSV title" },
      attributes: parsed.attributes,
      properties: parsed.properties,
      tags,
      titleBlock: "off",
    });
    assert.equal(off.title, "CSV title");
    assert.equal(off.drawingNumber, "");
    assert.equal(off.sources.partNumber, "");
  });

  it("plans one drawing and a revision when the CSV number is blank and the title block number matches", () => {
    const first = fillFromTitleBlock({
      csv: blank,
      attributes: { DWG_NO: "PN-BLOCK", REV: "A", TITLE: "Block title" },
      properties: {},
      tags,
      titleBlock: "ok",
    });
    const second = fillFromTitleBlock({
      csv: blank,
      attributes: { DWG_NO: "PN-BLOCK", REV: "B" },
      properties: {},
      tags,
      titleBlock: "ok",
    });
    const planned = planImport(
      [
        source({ ordinal: 0, filename: "a.dwg", revision: first.revision, drawingNumber: first.drawingNumber, title: first.title }),
        source({ ordinal: 1, filename: "b.dwg", revision: second.revision, drawingNumber: second.drawingNumber }),
      ],
      [],
      "skip",
      null,
    );
    assert.equal(planned[0]!.action, "import");
    assert.equal(planned[0]!.plannedNumber, "PN-BLOCK");
    assert.equal(planned[1]!.action, "revision");
    assert.equal(planned[1]!.plannedNumber, "PN-BLOCK");
  });

  it("drops planning notes before the revision properties are stored", () => {
    const raw = JSON.stringify({
      Material: "Steel",
      createdBy: "ada",
      _sources: { title: "title" },
      _titleBlock: "ok",
      _material: "Steel",
    });
    assert.deepEqual(JSON.parse(publicProperties(raw)), { Material: "Steel", createdBy: "ada" });
  });

  it("rejects a duplicate tag and a tag that is not a name", () => {
    assert.throws(() => cleanTitleTags([{ tag: "TITLE", field: "title" }, { tag: "title", field: "description" }]), /already/);
    assert.throws(() => cleanTitleTags([{ tag: "1TITLE", field: "title" }]), /letters/);
    assert.deepEqual(cleanTitleTags([{ tag: "", field: "title" }, { tag: "DWG NO", field: "partNumber" }]), [
      { tag: "DWG_NO", field: "partNumber" },
    ]);
  });
});

describe("dwg2dxf title read", () => {
  it("reports a missing dwg2dxf without throwing", async () => {
    const result = await readTitleDxf(Buffer.from("AC1032synthetic"), { binary: "/tmp/crok-no-dwg2dxf" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.missing, true);
      assert.equal(result.detail, "missing");
    }
  });

  it("stops a drawing over the size limit before starting dwg2dxf", async () => {
    const bytes = Buffer.alloc(CONVERT_MAX_INPUT + 1, 0x41);
    bytes.write("AC1032");
    const result = await readTitleDxf(bytes, { binary: "/tmp/crok-no-dwg2dxf" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.detail, "too_large");
  });

  it("starts dwg2dxf only as an external process", () => {
    const server = readFileSync(new URL("./title-block.ts", import.meta.url), "utf8");
    const core = readFileSync(new URL("./title-block-core.ts", import.meta.url), "utf8");
    assert.match(server, /convertDwgToDxf/);
    assert.doesNotMatch(server, /libredwg|child_process/);
    assert.doesNotMatch(core, /dwg-convert|child_process|convertDwgToDxf/);
  });
});
