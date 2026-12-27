import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BID_POINTS_DENIED,
  BID_POINTS_FILE_MAX,
  BID_POINTS_REQUEST_MAX,
  CONTROLLED_PACKAGES,
  MARKINGS,
  assertBidPointsRole,
  assertColumnMap,
  assertDraftEstimate,
  assertMarking,
  assertPackage,
  assertPointsFileSize,
  canImportBidPoints,
  combineColumnMap,
  emptyColumnMap,
  extractPoints,
  formatCites,
  groupPoints,
  guessColumnMap,
  parseCsvPoints,
  sniffPointsFile,
  type PackageSetup,
  type PointSource,
} from "./bid-points-core.ts";

const defs = { area: "A wing of the building", system: "One mechanical train", zone: "A room or a level" };

function row(partial: Partial<PointSource> & Pick<PointSource, "row" | "tag">): PointSource {
  return {
    sheet: "Points",
    pointType: "AI",
    equipment: "Fan 1",
    area: "West",
    system: "Air",
    zone: "Roof",
    qty: "1",
    description: "",
    ...partial,
  };
}

const setup = (patch: Partial<PackageSetup> = {}): PackageSetup => ({
  marking: "Internal",
  documents: { points: true, equipment: false, specs: false, drawings: false },
  primary: "points",
  definitions: defs,
  buildType: "in-house",
  ...patch,
});

describe("points import gates", () => {
  it("stops any marking other than Internal", () => {
    assert.doesNotThrow(() => assertMarking("Internal"));
    for (const marking of MARKINGS) {
      if (marking === "Internal") continue;
      assert.throws(() => assertMarking(marking), new Error(CONTROLLED_PACKAGES));
    }
    assert.throws(() => assertPackage(setup({ marking: "CUI" })), new Error(CONTROLLED_PACKAGES));
    assert.throws(() => assertPackage(setup({ marking: "ITAR" })), new Error(CONTROLLED_PACKAGES));
  });

  it("keeps specs and drawings off and requires a definition", () => {
    assert.throws(() => assertPackage(setup({ documents: { points: true, equipment: false, specs: true, drawings: false } })), /not available yet/);
    assert.throws(() => assertPackage(setup({ primary: "drawings" })), /not available yet|points list or an equipment/);
    assert.throws(() => assertPackage(setup({ definitions: { ...defs, zone: "  " } })), /Define zone/);
    assert.doesNotThrow(() => assertPackage(setup({ documents: { points: false, equipment: true, specs: false, drawings: false }, primary: "equipment", buildType: "mixed" })));
  });

  it("refuses an accepted or won estimate and anything that is not a draft", () => {
    assert.doesNotThrow(() => assertDraftEstimate("estimate", "draft"));
    assert.doesNotThrow(() => assertDraftEstimate("estimate", null));
    assert.throws(() => assertDraftEstimate("won", "draft"), /won/);
    assert.throws(() => assertDraftEstimate("estimate", "accepted"), /accepted/);
    assert.throws(() => assertDraftEstimate("estimate", "published"), /draft/);
    assert.throws(() => assertDraftEstimate("active", "draft"), /draft/);
  });

  it("allows estimator, chief estimator, admin, and owner", () => {
    for (const role of ["estimator", "chief_estimator", "chief-estimator", "Chief Estimator", "admin", "owner"]) {
      assert.equal(canImportBidPoints({ role, isOwner: false }), true, role);
    }
    assert.equal(canImportBidPoints({ role: "viewer", isOwner: true }), true);
    for (const role of ["viewer", "it", "it_admin", "developer", "project_manager"]) {
      assert.equal(canImportBidPoints({ role, isOwner: false }), false, role);
      assert.throws(() => assertBidPointsRole({ role, isOwner: false }), new Error(BID_POINTS_DENIED));
    }
  });
});

describe("points column mapping", () => {
  it("matches point columns and keeps each column once", () => {
    const headers = ["Point name", "Point type", "Equipment", "Area", "System", "Zone", "Qty", "Description"];
    const map = guessColumnMap(headers);
    assert.deepEqual(map, { tag: 0, pointType: 1, equipment: 2, area: 3, system: 4, zone: 5, qty: 6, description: 7 });
    const aliases = guessColumnMap(["IO Tag", "Signal", "Device", "Building", "System name", "Room", "Quantity", "Desc"]);
    assert.equal(aliases.tag, 0);
    assert.equal(aliases.pointType, 1);
    assert.equal(aliases.equipment, 2);
    assert.equal(aliases.area, 3);
    assert.equal(aliases.system, 4);
    assert.equal(aliases.zone, 5);
    assert.equal(aliases.qty, 6);
    assert.equal(aliases.description, 7);
  });

  it("prefers a remembered header name when the columns move", () => {
    const guess = guessColumnMap(["Tag", "Area", "Notes"]);
    const moved = ["Notes", "Area", "Tag"];
    const combined = combineColumnMap(moved, { tag: "Tag", area: "Area" }, guess);
    assert.equal(combined.tag, 2);
    assert.equal(combined.area, 1);
    assert.throws(() => assertColumnMap(moved, emptyColumnMap()), /point name/);
    assert.throws(() => assertColumnMap(moved, { ...emptyColumnMap(), tag: 2, area: 2 }), /once/);
  });
});

describe("points grouping", () => {
  it("builds an area, system, zone, and shell tree and cites sheet rows", () => {
    const tree = groupPoints(
      [
        row({ row: 2, tag: "PT-100", pointType: "AI", description: "Supply temp" }),
        row({ row: 3, tag: "PT-101", pointType: "AO", description: "Damper" }),
        row({ row: 4, tag: "PT-200", pointType: "DI", equipment: "Pump 1", area: "East", system: "Water", zone: "Pit", qty: "2", description: "Run status" }),
      ],
      defs,
    );
    assert.equal(tree.definitions.area, defs.area);
    assert.deepEqual(tree.counts, { areas: 2, systems: 2, zones: 2, shells: 2, points: 3 });
    assert.deepEqual(tree.unmapped, []);
    assert.deepEqual(tree.ambiguous, []);
    const west = tree.areas.find((area) => area.name === "West");
    assert.ok(west);
    assert.equal(west.systems[0]?.name, "Air");
    assert.equal(west.systems[0]?.zones[0]?.shells[0]?.name, "Fan 1");
    assert.deepEqual(
      west.systems[0]?.zones[0]?.shells[0]?.points.map((point) => point.tag),
      ["PT-100", "PT-101"],
    );
    assert.equal(formatCites(west.cites), "Points rows 2, 3");
    assert.equal(tree.areas.some((area) => area.name === defs.area), false);
  });

  it("lists a blank point, a blank area, a bad type, and conflicting hints", () => {
    const blank = groupPoints([row({ row: 5, tag: "", area: "East" }), row({ row: 6, tag: "PT-1", area: "" })], defs);
    assert.equal(blank.unmapped[0]?.reason, "No point name.");
    assert.equal(blank.unmapped[1]?.reason, "No area hint.");
    assert.equal(blank.counts.points, 0);

    const bad = groupPoints([row({ row: 7, tag: "PT-300", pointType: "XX" })], defs);
    assert.equal(bad.ambiguous[0]?.reason, "Point type is not AI, AO, DI, or DO.");

    const moved = groupPoints(
      [
        row({ row: 2, tag: "PT-100", area: "West" }),
        row({ row: 8, tag: "PT-100", area: "East", system: "Water", zone: "Pit", equipment: "Pump 1" }),
      ],
      defs,
    );
    assert.equal(moved.ambiguous.length, 2);
    assert.equal(moved.ambiguous[0]?.reason, "Point name is in more than one place.");
    assert.equal(moved.counts.points, 0);

    const split = groupPoints(
      [
        row({ row: 2, tag: "PT-100", area: "West", system: "Air" }),
        row({ row: 9, tag: "PT-500", area: "East", system: "Air", equipment: "Skid" }),
      ],
      defs,
    );
    assert.equal(split.ambiguous.every((issue) => issue.reason === "System is under more than one area."), true);

    const zone = groupPoints(
      [
        row({ row: 2, tag: "PT-100", system: "Air", zone: "Roof" }),
        row({ row: 10, tag: "PT-600", system: "Water", zone: "Roof", equipment: "Pump 1" }),
      ],
      defs,
    );
    assert.equal(zone.ambiguous.every((issue) => issue.reason === "Zone is under more than one system."), true);
  });

  it("uses the point name as the shell when equipment is blank", () => {
    const tree = groupPoints([row({ row: 2, tag: "PT-100", equipment: "" })], defs);
    assert.equal(tree.areas[0]?.systems[0]?.zones[0]?.shells[0]?.name, "PT-100");
    assert.equal(tree.counts.shells, 1);
  });

  it("reads a csv and sniffs the bytes", () => {
    const text = 'Tag,Area\n"PT-100","West, wing"\n\nPT-101,East\n';
    const parsed = parseCsvPoints(text);
    assert.deepEqual(parsed.headers, ["Tag", "Area"]);
    assert.equal(parsed.rows[0]?.row, 2);
    assert.equal(parsed.rows[0]?.cells[1], "West, wing");
    assert.equal(parsed.rows[1]?.row, 4);
    const extracted = extractPoints("csv", parsed.rows, guessColumnMap(parsed.headers));
    assert.equal(extracted[0]?.tag, "PT-100");
    assert.equal(extracted[0]?.area, "West, wing");
    const csv = new TextEncoder().encode(text);
    assert.equal(sniffPointsFile("points.csv", csv).mime, "text/csv");
    assert.throws(() => sniffPointsFile("notes.pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), /xlsx or \.csv/);
    assert.throws(() => sniffPointsFile("points.csv", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), /not a \.csv/);
    assert.throws(() => sniffPointsFile("points.xlsx", csv), /not an \.xlsx/);
    assert.equal(BID_POINTS_REQUEST_MAX, 8 * 1024 * 1024);
    assert.equal(BID_POINTS_FILE_MAX, 100 * 1024 * 1024);
    assert.throws(() => assertPointsFileSize(BID_POINTS_FILE_MAX + 1), /100 MB/);
  });
});

describe("points import stays off the estimate", () => {
  it("does not write builder tables, and the screen uses the shelf upload", () => {
    const root = join(import.meta.dirname, "..", "..");
    const run = readFileSync(join(root, "src/lib/bid-points-run.ts"), "utf8");
    const server = readFileSync(join(root, "src/lib/bid-points.ts"), "utf8");
    const desk = readFileSync(join(root, "src/components/bid-points-desk.tsx"), "utf8");
    assert.match(run, /kind = \$3|BID_POINTS_KIND/);
    assert.match(run, /shop_import_files/);
    assert.match(run, /requireCleanUploadRetry/);
    assert.doesNotMatch(run, /estimate_builder_|insert into line_items|insert into projects|storeShopFile/);
    assert.match(server, /readOwnedUpload/);
    assert.match(server, /acceptBidPointsFile/);
    for (const name of ["getBidPointsDesk", "startBidPointsBatch", "finishBidPointsUpload", "saveBidPointsMapping", "getBidPointsPreview"]) {
      const start = server.indexOf(`export const ${name} = createServerFn`);
      assert.ok(start >= 0, name);
      assert.match(server.slice(start, start + 400), /authMiddleware/);
    }
    assert.match(desk, /kind: "shelf"/);
    assert.match(desk, /SHELF_FILE_MAX_BYTES/);
    assert.match(desk, /finishBidPointsUpload/);
    assert.match(desk, /type="file"/);
    assert.match(desk, /CONTROLLED_PACKAGES/);
    assert.equal(CONTROLLED_PACKAGES, "Controlled packages are not supported yet.");
    assert.match(desk, /not available yet/);
    assert.match(desk, /Preview only/);
    assert.match(desk, /Commit — not available yet/);
  });
});
