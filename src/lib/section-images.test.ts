import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import { PROPOSAL_LOCKED_HINT } from "./accepted-estimate-lock.ts";
import { parseRevisionSnapshot, revisionSnapshotOf, sectionImagesForPrint } from "./revision-proposal-core.ts";
import type { Job, LineItem } from "./types.ts";
import {
  copySectionImageLinks,
  insertSectionImage,
  listProjectSectionImageRows,
  listSectionImageRows,
  orderSectionImages,
  removeSectionImageRow,
} from "./section-images-db.ts";
import type { NoteQuery } from "./note-images-db.ts";
import {
  fitImageBox,
  holdAcceptanceWhole,
  movedImageOrder,
  planSectionImageSheets,
  sameImageIdSet,
  sectionImageCaption,
  sliceIndexForSectionEnd,
} from "./section-images-core.ts";
import { pageSlices } from "./proposal-pages-core.ts";
import { prepareSectionImage, sanitizeSectionSvg, sniffSectionImage } from "./section-image-format.ts";
import { decodeNoteImage } from "./note-image-process.ts";

const root = join(import.meta.dirname, "../..");

describe("section image pages", () => {
  it("leaves the content pages unchanged when printing is off or there are no images", () => {
    const slices = [
      { contentStart: 0, contentEnd: 900, pageStart: 0 },
      { contentStart: 900, contentEnd: 1800, pageStart: 900 },
      { contentStart: 1800, contentEnd: Number.POSITIVE_INFINITY, pageStart: 1800 },
    ];
    const image = { id: 1, src: "/api/note-image?id=1&kind=full", width: 400, height: 300 };
    const off = planSectionImageSheets(slices, [
      { sectionId: 4, title: "Panel", endY: 1400, printImages: false, images: [image] },
    ]);
    const empty = planSectionImageSheets(slices, [
      { sectionId: 4, title: "Panel", endY: 1400, printImages: true, images: [] },
    ]);
    const none = planSectionImageSheets(slices, []);
    for (const plan of [off, empty, none]) {
      assert.deepEqual(plan, slices.map((slice) => ({ kind: "content", slice })));
      assert.equal(plan.some((sheet) => sheet.kind === "image"), false);
    }
    assert.equal(off[0] && off[0].kind === "content" ? off[0].slice : null, slices[0]);
    assert.equal(off[1] && off[1].kind === "content" ? off[1].slice : null, slices[1]);
    assert.equal(off[2] && off[2].kind === "content" ? off[2].slice : null, slices[2]);
  });

  it("inserts one image page after the section, with the section caption", () => {
    const slices = [
      { contentStart: 0, contentEnd: 900 },
      { contentStart: 900, contentEnd: 1800 },
      { contentStart: 1800, contentEnd: Number.POSITIVE_INFINITY },
    ];
    const images = [
      { id: 1, src: "/img/1", width: 800, height: 400 },
      { id: 2, src: "/img/2", width: 400, height: 800 },
      { id: 3, src: "/img/3", width: 500, height: 500 },
    ];
    const plan = planSectionImageSheets(slices, [
      { sectionId: 4, title: "Panel", endY: 1400, printImages: true, images },
      { sectionId: 9, title: "Gear", endY: 2000, printImages: true, images: [images[0]!] },
    ]);
    const content = plan.filter((sheet) => sheet.kind === "content");
    assert.deepEqual(content.map((sheet) => (sheet.kind === "content" ? sheet.slice : null)), slices);
    assert.equal(plan[0]?.kind, "content");
    assert.equal(plan[1]?.kind, "content");
    assert.equal(plan[2]?.kind, "image");
    assert.equal(plan[3]?.kind, "image");
    assert.equal(plan[4]?.kind, "image");
    assert.equal(plan[5]?.kind, "content");
    assert.equal(plan[6]?.kind, "image");
    if (plan[3]?.kind !== "image" || plan[6]?.kind !== "image") return;
    assert.equal(plan[3].caption, "Section: Panel - Image 2 of 3");
    assert.equal(plan[3].src, "/img/2");
    assert.equal(sectionImageCaption("  Panel  ", 2, 3), "Section: Panel - Image 2 of 3");
    assert.equal(plan[6].caption, "Section: Gear - Image 1 of 1");
    assert.equal(sliceIndexForSectionEnd(slices, 1800), 1);
    assert.equal(sliceIndexForSectionEnd(slices, 1800.4), 1);
  });

  it("splits a shared page so each image sheet follows the parts and precedes the summary", () => {
    const slices = [
      { contentStart: 0, contentEnd: 900, pageStart: 0, repeatHeader: 0 },
      { contentStart: 900, contentEnd: 1800, pageStart: 900, repeatHeader: 12 },
      { contentStart: 1800, contentEnd: Number.POSITIVE_INFINITY, pageStart: 1800, repeatHeader: 0 },
    ];
    const images = [
      { id: 1, src: "/img/wide", width: 4000, height: 600 },
      { id: 2, src: "/img/tall", width: 600, height: 4000 },
    ];
    const plan = planSectionImageSheets(slices, [
      { sectionId: 4, title: "Panel", endY: 1400, resumeY: 1500, printImages: true, images },
      { sectionId: 9, title: "Gear", endY: 2100, printImages: true, images: [images[0]!] },
    ]);
    const kinds = plan.map((sheet) => sheet.kind);
    assert.deepEqual(kinds, ["content", "content", "image", "image", "content", "content", "image"]);
    const head = plan[1];
    const summary = plan[4];
    const nextSection = plan[5];
    if (head?.kind !== "content" || summary?.kind !== "content" || nextSection?.kind !== "content") return;
    assert.equal(head.slice.contentStart, 900);
    assert.equal(head.slice.contentEnd, 1500);
    assert.equal(head.slice.pageStart, 900);
    assert.equal(head.slice.repeatHeader, 12);
    assert.equal(summary.slice.contentStart, 1500);
    assert.equal(summary.slice.contentEnd, 1800);
    assert.equal(summary.slice.repeatHeader, 0);
    assert.equal(nextSection.slice, slices[2]);
    if (plan[2]?.kind !== "image" || plan[3]?.kind !== "image" || plan[6]?.kind !== "image") return;
    assert.equal(plan[2].caption, "Section: Panel - Image 1 of 2");
    assert.equal(plan[3].caption, "Section: Panel - Image 2 of 2");
    assert.equal(plan[3].src, "/img/tall");
    assert.equal(plan[6].caption, "Section: Gear - Image 1 of 1");
    const laterSummary = planSectionImageSheets(slices, [
      { sectionId: 4, title: "Panel", endY: 1400, resumeY: 1900, printImages: true, images: [images[0]!] },
    ]);
    assert.equal(laterSummary[1]?.kind, "content");
    assert.equal(laterSummary[2]?.kind, "image");
    assert.equal(laterSummary[3]?.kind, "content");
    if (laterSummary[1]?.kind === "content") assert.equal(laterSummary[1].slice, slices[1]);
    const tight = planSectionImageSheets(
      [{ contentStart: 0, contentEnd: Number.POSITIVE_INFINITY, pageStart: 0, repeatHeader: 0 }],
      [{ sectionId: 4, title: "Panel", endY: 400, resumeY: 400.2, printImages: true, images: [images[0]!] }],
    );
    assert.equal(tight[0]?.kind, "content");
    assert.equal(tight[1]?.kind, "image");
    assert.equal(tight.length, 2);
    const sliver = planSectionImageSheets(
      [{ contentStart: 900, contentEnd: 1800, pageStart: 900, repeatHeader: 0 }],
      [{ sectionId: 4, title: "Panel", endY: 1400, resumeY: 1792, printImages: true, images: [images[0]!] }],
    );
    assert.equal(sliver.length, 2);
    assert.equal(sliver[0]?.kind, "content");
    if (sliver[0]?.kind === "content") assert.equal(sliver[0].slice.contentEnd, 1800);
  });

  it("emits the acceptance block once and never splits it when image sheets precede the summary", () => {
    const pageH = 900;
    const block = { top: 910, bottom: 1400, contentBottom: 1400 };
    const hits = (
      plan: { kind: string; slice?: { contentStart: number; contentEnd?: number } }[],
      range: { top: number; bottom: number },
    ) =>
      plan.filter((sheet) => {
        if (sheet.kind !== "content" || !sheet.slice) return false;
        const end = sheet.slice.contentEnd ?? Number.POSITIVE_INFINITY;
        return sheet.slice.contentStart < range.bottom - 0.5 && end > range.top + 0.5;
      });
    const atoms = [
      { top: 0, bottom: 750 },
      { top: 760, bottom: 900 },
      { top: block.top, bottom: block.bottom, keepWhole: true },
    ];
    const slices = pageSlices(atoms, pageH);
    const withImages = planSectionImageSheets(slices, [{
      sectionId: 4,
      title: "Panel",
      endY: 750,
      resumeY: 760,
      printImages: true,
      images: [{ id: 1, src: "/img/panel", width: 800, height: 600 }],
    }]);
    const fitted = holdAcceptanceWhole(withImages, block, pageH);
    const once = hits(fitted, block);
    assert.equal(once.length, 1);
    const owner = once[0]?.slice;
    assert.ok(owner);
    assert.ok(owner.contentStart <= block.top);
    assert.ok((owner.contentEnd ?? Number.POSITIVE_INFINITY) >= block.bottom);
    assert.ok(block.bottom - owner.contentStart <= pageH);
    const imageAt = fitted.findIndex((sheet) => sheet.kind === "image");
    const ownerAt = fitted.findIndex(
      (sheet) => sheet.kind === "content" && sheet.slice.contentStart === owner.contentStart,
    );
    assert.ok(imageAt >= 0 && imageAt < ownerAt);
    assert.equal(fitted.filter((sheet) => sheet.kind === "image").length, 1);

    const tooTall = { top: 910, bottom: 1700, contentBottom: 1700 };
    const tallAtoms = [
      { top: 0, bottom: 750 },
      { top: 760, bottom: 900 },
      { top: tooTall.top, bottom: tooTall.bottom, keepWhole: true },
    ];
    const tallPlan = holdAcceptanceWhole(
      planSectionImageSheets(pageSlices(tallAtoms, pageH), [{
        sectionId: 4,
        title: "Panel",
        endY: 750,
        resumeY: 760,
        printImages: true,
        images: [{ id: 1, src: "/img/panel", width: 800, height: 600 }],
      }]),
      tooTall,
      pageH,
    );
    const tallCover = tallPlan.filter((sheet) => {
      if (sheet.kind !== "content") return false;
      const end = sheet.slice.contentEnd ?? Number.POSITIVE_INFINITY;
      return sheet.slice.contentStart < tooTall.bottom - 0.5 && end > tooTall.top + 0.5;
    });
    assert.equal(tallCover.length, 1);
    const tallOwner = tallCover[0];
    assert.equal(tallOwner?.kind, "content");
    if (tallOwner?.kind !== "content") return;
    assert.equal(tallOwner.slice.contentStart, tooTall.top);
    assert.ok((tallOwner.slice.contentEnd ?? Number.POSITIVE_INFINITY) >= tooTall.bottom);
    assert.ok(tooTall.bottom - tallOwner.slice.contentStart <= pageH);
    const ahead = tallPlan.filter((sheet) => sheet.kind === "content" && sheet.slice.contentEnd != null && sheet.slice.contentEnd <= tooTall.top + 0.5);
    assert.ok(ahead.length >= 1);
  });

  it("fits the picture inside the box and keeps the aspect ratio", () => {
    const wide = fitImageBox({ width: 200, height: 100 }, { width: 100, height: 100 });
    assert.equal(wide.width, 100);
    assert.equal(wide.height, 50);
    assert.equal(wide.offsetX, 0);
    assert.equal(wide.offsetY, 25);
    const small = fitImageBox({ width: 10, height: 20 }, { width: 100, height: 100 });
    assert.equal(small.width, 20);
    assert.equal(small.height, 40);
    assert.equal(small.offsetX, 40);
    assert.equal(small.offsetY, 30);
    const widePage = fitImageBox({ width: 4000, height: 600 }, { width: 700, height: 900 });
    assert.equal(Math.round(widePage.width), 700);
    assert.ok(widePage.height < 900);
    assert.ok(Math.abs(widePage.width / widePage.height - 4000 / 600) < 0.02);
    const tallPage = fitImageBox({ width: 600, height: 4000 }, { width: 700, height: 900 });
    assert.equal(Math.round(tallPage.height), 900);
    assert.ok(tallPage.width < 700);
    assert.ok(Math.abs(tallPage.width / tallPage.height - 600 / 4000) < 0.02);
    const square = fitImageBox({ width: 4000, height: 4000 }, { width: 700, height: 900 });
    assert.equal(Math.round(square.width), 700);
    assert.equal(Math.round(square.height), 700);
    const onePage = planSectionImageSheets(
      [{ contentStart: 0, contentEnd: Number.POSITIVE_INFINITY }],
      [{
        sectionId: 1,
        title: "Panel",
        endY: 20,
        printImages: true,
        images: [
          { id: 1, src: "/wide", width: 4000, height: 600 },
          { id: 2, src: "/tall", width: 600, height: 4000 },
        ],
      }],
    );
    assert.equal(onePage.filter((sheet) => sheet.kind === "image").length, 2);
    assert.equal(onePage[0]?.kind, "content");
    const tall = fitImageBox({ width: 100, height: 200 }, { width: 100, height: 100 });
    assert.equal(tall.width, 50);
    assert.equal(tall.height, 100);
    assert.equal(tall.offsetX, 25);
    assert.equal(tall.offsetY, 0);
    assert.ok(wide.width <= 100 && wide.height <= 100);
    assert.ok(tall.width <= 100 && tall.height <= 100);
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    const fit = css.slice(css.indexOf(".pp-image-fit {"), css.indexOf(".pp-image-fit {") + 200);
    assert.match(fit, /object-fit:\s*contain/);
    assert.match(fit, /max-width:\s*100%/);
    assert.match(fit, /max-height:\s*100%/);
    assert.match(fit, /width:\s*auto/);
    const frame = css.slice(css.indexOf(".pp-image-frame {"), css.indexOf(".pp-image-frame {") + 200);
    assert.match(frame, /align-items:\s*center/);
    assert.match(frame, /justify-content:\s*center/);
    const sectionPage = css.slice(css.indexOf(".pp-table tbody.pp-section-page {"), css.indexOf(".pp-table tbody.pp-section-page {") + 120);
    assert.match(sectionPage, /break-before:\s*page/);
    assert.doesNotMatch(sectionPage, /pp-image/);
  });

  it("renders the image page with the section caption and the running footer", () => {
    const page = readFileSync(join(root, "src/components/section-image-page.tsx"), "utf8");
    assert.match(page, /data-testid="proposal-image-page"/);
    assert.doesNotMatch(page, /pp-letterhead/);
    assert.doesNotMatch(page, /proposal-image-header/);
    assert.match(page, /data-testid="proposal-image-caption"/);
    assert.match(page, /\{caption\}/);
    assert.match(page, /className="pp-sheet-run"/);
    assert.match(page, /className="pp-sheet-page"/);
    assert.match(page, /Page \{index \+ 1\} of \{total\}/);
    assert.match(page, /className="pp-image-fit"/);
    assert.match(page, /alt=\{caption\}/);
    assert.match(page, /querySelector\("\.proposal-accred-footer"\)/);
    assert.match(page, /dataset\.runfoot/);
    const doc = readFileSync(join(root, "src/components/proposal-doc.tsx"), "utf8");
    assert.equal(doc.includes("proposal-image-page"), false);
    assert.equal(doc.includes("pp-image-fit"), false);
    assert.equal(doc.includes("SectionImageSheet"), false);
    const guides = readFileSync(join(root, "src/components/proposal-page-guides.tsx"), "utf8");
    assert.match(guides, /planSectionImageSheets/);
    assert.match(guides, /holdAcceptanceWhole/);
    assert.match(guides, /keepWhole: true/);
    assert.match(guides, /accept\.remove\(\)/);
    assert.match(guides, /data-pp-section-end/);
    assert.match(guides, /trailingResumeY/);
    assert.match(guides, /resumeY: trailingResumeY/);
    assert.match(guides, /\.pp-notes, \.pp-close, \.pp-accept, \.pp-appendix/);
    assert.match(guides, /<SectionImageSheet/);
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    const printCss = css.slice(css.indexOf("@media print {"));
    assert.match(printCss, /\.pp-sheet \{[^}]*break-after:\s*page/s);
    assert.match(printCss, /\.pp-sheet:last-child \{[^}]*break-after:\s*auto/s);
    assert.match(page, /className="pp-sheet"/);
    const print = readFileSync(join(root, "src/routes/print.$ref.tsx"), "utf8");
    assert.match(print, /sectionPrints=\{sectionPrints\}/);
    assert.match(print, /snapQ\.data\?\.sectionImages/);
    assert.match(print, /noteImageUrl\(image\.imageId, "full"\)/);
    assert.doesNotMatch(print, /NO_SECTION_PRINTS/);
    const publish = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
    assert.match(publish, /sectionImages: snapshotImages\(images\)/);
    assert.match(publish, /sectionImages: sectionImagesForPrint\(snap, linked\)/);
    const accept = readFileSync(join(root, "src/lib/accept-estimate-core.ts"), "utf8");
    assert.match(accept, /listProjectSectionImageRows/);
    assert.match(accept, /sectionImages: imageRows\.map/);
  });

  it("prints each image on a locked accepted revision, and ignores a later attach", () => {
    const line: LineItem = {
      id: 1,
      projectId: 4,
      section: "Material",
      partNumber: "PN-1",
      description: "Panel feeder",
      qty: 1,
      unit: "ea",
      unitCost: 100,
      sortOrder: 0,
      estimateSectionId: 4,
      estimateSectionName: "Panel",
    };
    const job: Job = {
      id: 4,
      isTest: true,
      year: 2026,
      seq: 1,
      number: "000014-2026",
      name: "Synthetic mill",
      client: "Harbor Fixture",
      description: "Panel room",
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
      printLogoId: null,
      createdAt: "2026-04-01T00:00:00.000Z",
      status: "estimate",
      bidState: "accepted",
      jobStart: null,
      jobFinish: null,
      pmOwner: "",
      pmNotes: "",
      proposalShow: "itemized",
      items: [line],
      changes: [],
      schedule: [],
      attachments: [],
      totals: {
        direct: 100,
        business: 0,
        overhead: 0,
        profit: 0,
        tax: 0,
        baseline: 100,
        changes: 0,
        revised: 100,
        byGroup: { Material: 100 },
        partsLabor: 100,
      },
      sections: [{
        id: 4,
        projectId: 4,
        name: "Panel",
        sortOrder: 0,
        isDefault: true,
        description: "",
        printImages: true,
      }],
    };
    const frozen = [
      { sectionId: 4, id: 11, imageId: 41, width: 800, height: 400, sortOrder: 0 },
      { sectionId: 4, id: 12, imageId: 42, width: 400, height: 800, sortOrder: 1 },
    ];
    const snap = parseRevisionSnapshot(JSON.stringify(revisionSnapshotOf({ ...job, sectionImages: frozen })));
    assert.ok(snap);
    assert.equal(snap.sections[0]?.printImages, true);
    assert.equal(snap.sectionImages?.length, 2);
    const later = [{ sectionId: 4, id: 99, imageId: 99, width: 10, height: 10, sortOrder: 0 }];
    const used = sectionImagesForPrint(snap, later);
    assert.deepEqual(used.map((image) => image.imageId), [41, 42]);
    const slices = [{ contentStart: 0, contentEnd: Number.POSITIVE_INFINITY }];
    const plan = planSectionImageSheets(slices, [{
      sectionId: 4,
      title: "Panel",
      endY: 40,
      printImages: true,
      images: used.map((image) => ({
        id: image.id,
        src: `/api/note-image?id=${image.imageId}&kind=full`,
        width: image.width,
        height: image.height,
      })),
    }]);
    assert.equal(plan[0]?.kind, "content");
    assert.equal(plan.filter((sheet) => sheet.kind === "image").length, 2);
    if (plan[1]?.kind !== "image" || plan[2]?.kind !== "image") return;
    assert.equal(plan[1].caption, "Section: Panel - Image 1 of 2");
    assert.equal(plan[2].src, "/api/note-image?id=42&kind=full");
    const older = parseRevisionSnapshot({
      items: [{ section: "Material", description: "Panel feeder", qty: 1, unit: "ea", unitCost: 100 }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
      sections: [{ id: 4, name: "Panel", description: "", sortOrder: 0, printImages: true }],
    });
    assert.ok(older);
    assert.equal(older.sectionImages, undefined);
    assert.deepEqual(
      sectionImagesForPrint(older, frozen).map((image) => image.imageId),
      [41, 42],
    );
    const off = parseRevisionSnapshot({
      ...older,
      sections: [{ id: 4, name: "Panel", description: "", sortOrder: 0 }],
    });
    assert.ok(off);
    assert.deepEqual(sectionImagesForPrint(off, frozen), []);
    const emptied = parseRevisionSnapshot({ ...JSON.parse(JSON.stringify(snap)), sectionImages: [] });
    assert.ok(emptied);
    assert.deepEqual(sectionImagesForPrint(emptied, later), []);
  });
});

describe("section image records", () => {
  it("keeps images on the shop that owns them, and copies the order", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table shop_images (
        id bigserial primary key,
        shop_id text not null,
        name text not null,
        width integer not null,
        height integer not null,
        in_library boolean not null default false
      );
      create table estimate_section_images (
        id bigserial primary key,
        shop_id text not null,
        project_id integer not null,
        section_id integer not null,
        image_id bigint not null,
        sort_order integer not null default 0
      );
    `);
    const q: NoteQuery = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    await q.query(
      `insert into shop_images (id, shop_id, name, width, height) values
        (1, 'shop-a', 'Panel photo', 640, 480),
        (2, 'shop-a', 'Gear photo', 480, 640),
        (3, 'shop-b', 'Other shop', 10, 10)`,
    );
    await insertSectionImage(q, { shopId: "shop-a", projectId: 1, sectionId: 7, imageId: 1 });
    await insertSectionImage(q, { shopId: "shop-a", projectId: 1, sectionId: 7, imageId: 2 });
    await insertSectionImage(q, { shopId: "shop-b", projectId: 1, sectionId: 7, imageId: 3 });
    const own = await listSectionImageRows(q, "shop-a", 1);
    assert.deepEqual((await listProjectSectionImageRows(q, 1)).map((row) => row.name), ["Panel photo", "Gear photo", "Other shop"]);
    assert.deepEqual(own.map((row) => row.name), ["Panel photo", "Gear photo"]);
    assert.deepEqual(await listSectionImageRows(q, "shop-b", 1).then((rows) => rows.map((row) => row.name)), ["Other shop"]);
    assert.deepEqual(await listSectionImageRows(q, "shop-a", 2), []);
    const ids = own.map((row) => row.id);
    assert.equal(sameImageIdSet(ids, [ids[1]!, ids[0]!]), true);
    assert.equal(sameImageIdSet(ids, [ids[0]!]), false);
    const moved = movedImageOrder(ids, ids[0]!, 1);
    assert.deepEqual(moved, [ids[1], ids[0]]);
    await orderSectionImages(q, "shop-a", 1, 7, moved!);
    const ordered = await listSectionImageRows(q, "shop-a", 1);
    assert.deepEqual(ordered.map((row) => row.name), ["Gear photo", "Panel photo"]);
    await copySectionImageLinks(q, 1, 7, 2, 8);
    const copied = await listSectionImageRows(q, "shop-a", 2);
    assert.deepEqual(copied.map((row) => [row.sectionId, row.name]), [[8, "Gear photo"], [8, "Panel photo"]]);
    const removed = await removeSectionImageRow(q, "shop-a", 1, ordered[0]!.id);
    assert.equal(removed?.imageId, 2);
    assert.equal(await removeSectionImageRow(q, "shop-b", 1, ordered[0]!.id), null);
    const left = await listSectionImageRows(q, "shop-a", 1);
    assert.deepEqual(left.map((row) => row.name), ["Panel photo"]);
    await db.close();
  });

  it("stores the print switch like section notes and blocks a locked proposal", () => {
    const sql = readFileSync(join(root, "migrations/0226_estimate_section_images.sql"), "utf8");
    assert.match(sql, /print_images boolean not null default false/);
    assert.match(sql, /create table if not exists estimate_section_images/);
    assert.match(sql, /shop_id text not null/);
    assert.match(sql, /references shop_images/);
    assert.match(sql, /0156 is reserved/);
    const registry = readFileSync(join(root, "src/lib/company-archive-registry.ts"), "utf8");
    assert.match(registry, /table\("estimate_section_images", "estimate"\)/);
    const sections = readFileSync(join(root, "src/lib/estimate-sections.ts"), "utf8");
    const notes = sections.slice(sections.indexOf("export const saveSectionProposalNotes"), sections.indexOf("export const saveSectionPrintImages"));
    const print = sections.slice(sections.indexOf("export const saveSectionPrintImages"), sections.indexOf("export const saveSectionMultiplier"));
    assert.match(notes, /proposalLockedError\(\)/);
    assert.match(notes, /section\.locked\) throw proposalLockedError/);
    assert.match(print, /proposalLockedError\(\)/);
    assert.match(print, /section\.locked\) throw proposalLockedError/);
    assert.match(print, /update estimate_sections set print_images/);
    assert.equal(PROPOSAL_LOCKED_HINT, "Proposal is locked. Unlock the proposal to change this.");
    const upload = readFileSync(join(root, "src/lib/section-images.ts"), "utf8");
    assert.match(upload, /proposalLockedError\(\)/);
    assert.match(upload, /requireCleanUpload\(buf\)/);
    assert.match(upload, /prepareSectionImage\(buf\)/);
    assert.match(upload, /noteImageCountOk/);
    assert.match(upload, /shopId/);
    assert.match(upload, /estimateCanEdit/);
    assert.match(upload, /added a section image/);
    assert.match(upload, /removed a section image/);
    assert.match(upload, /reordered section images/);
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const blurb = detail.slice(detail.indexOf("function SectionBlurb"), detail.indexOf("function MoneyHead"));
    const groupAt = blurb.indexOf('data-testid="section-print-options"');
    const notesAt = blurb.indexOf('data-testid="section-proposal-notes"');
    const printAt = blurb.indexOf('data-testid="section-print-images"');
    assert.ok(groupAt > 0 && notesAt > groupAt && printAt > notesAt);
    assert.match(blurb.slice(notesAt, printAt), /Notes/);
    assert.match(blurb.slice(printAt, printAt + 280), /Images/);
    assert.match(blurb, /aria-label="Print options: Notes, Images"/);
    assert.match(blurb, /<Printer /);
    assert.match(blurb, /Print options/);
    assert.doesNotMatch(blurb, /Use notes on proposal|Print section images/);
    assert.equal(blurb.split('data-testid="section-proposal-notes-lock"').length, 2);
    assert.match(blurb, /data-testid="section-print-images"/);
    assert.match(blurb, /data-testid="section-proposal-notes"/);
    assert.match(blurb, /disabled=\{locked\}/);
    assert.match(blurb, /<SectionImages/);
    const ui = readFileSync(join(root, "src/components/section-images.tsx"), "utf8");
    assert.match(ui, /PROPOSAL_LOCKED_HINT/);
    assert.match(ui, /data-testid="section-image-thumb"/);
    assert.doesNotMatch(ui, /section-images-lock|Proposal is locked/);
    assert.match(ui, /type="file"/);
    assert.match(ui, /accept="image\/png,image\/jpeg,image\/webp,image\/gif,image\/bmp,image\/tiff,image\/svg\+xml/);
    const sheet = readFileSync(join(root, "src/components/section-image-page.tsx"), "utf8");
    assert.match(sheet, /fitImageBox/);
    assert.match(sheet, /SECTION_IMAGE_MAX_UPSCALE/);
  });
});

const FIXTURE = {
  png: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAAECAIAAAAiZtkUAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEUlEQVR4nGMwTJmOhhjIFQIAI7gcIRsRj0IAAAAASUVORK5CYII=",
  jpeg: "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUGEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgABAAGAwESAAISAAMSAP/aAAwDAQACEQMRAD8AmhohBH//2Q==",
  webp: "UklGRjYAAABXRUJQVlA4ICoAAACwAQCdASoGAAQAAgA0JaACdLoABGaAAP7u09/3BmfV2OH9zcW5+hQAAAA=",
  gif: "R0lGODlhBgAEAPcfMQAAACQAAEgAAGwAAJAAALQAANgAAPwAAAAkACQkAEgkAGwkAJAkALQkANgkAPwkAABIACRIAEhIAGxIAJBIALRIANhIAPxIAABsACRsAEhsAGxsAJBsALRsANhsAPxsAACQACSQAEiQAGyQAJCQALSQANiQAPyQAAC0ACS0AEi0AGy0AJC0ALS0ANi0APy0AADYACTYAEjYAGzYAJDYALTYANjYAPzYAAD8ACT8AEj8AGz8AJD8ALT8ANj8APz8AAAAVSQAVUgAVWwAVZAAVbQAVdgAVfwAVQAkVSQkVUgkVWwkVZAkVbQkVdgkVfwkVQBIVSRIVUhIVWxIVZBIVbRIVdhIVfxIVQBsVSRsVUhsVWxsVZBsVbRsVdhsVfxsVQCQVSSQVUiQVWyQVZCQVbSQVdiQVfyQVQC0VSS0VUi0VWy0VZC0VbS0Vdi0Vfy0VQDYVSTYVUjYVWzYVZDYVbTYVdjYVfzYVQD8VST8VUj8VWz8VZD8VbT8Vdj8Vfz8VQAAqiQAqkgAqmwAqpAAqrQAqtgAqvwAqgAkqiQkqkgkqmwkqpAkqrQkqtgkqvwkqgBIqiRIqkhIqmxIqpBIqrRIqthIqvxIqgBsqiRsqkhsqmxsqpBsqrRsqthsqvxsqgCQqiSQqkiQqmyQqpCQqrSQqtiQqvyQqgC0qiS0qki0qmy0qpC0qrS0qti0qvy0qgDYqiTYqkjYqmzYqpDYqrTYqtjYqvzYqgD8qiT8qkj8qmz8qpD8qrT8qtj8qvz8qgAA/yQA/0gA/2wA/5AA/7QA/9gA//wA/wAk/yQk/0gk/2wk/5Ak/7Qk/9gk//wk/wBI/yRI/0hI/2xI/5BI/7RI/9hI//xI/wBs/yRs/0hs/2xs/5Bs/7Rs/9hs//xs/wCQ/ySQ/0iQ/2yQ/5CQ/7SQ/9iQ//yQ/wC0/yS0/0i0/2y0/5C0/7S0/9i0//y0/wDY/yTY/0jY/2zY/5DY/7TY/9jY//zY/wD8/yT8/0j8/2z8/5D8/7T8/9j8//z8/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQEBAAfACwAAAAABgAEAAAIFwAzZYokcKCWTFoiaRIoKVMWgQczNQwIADs=",
  bmp: "Qk2GAAAAAAAAADYAAAAoAAAABgAAAAQAAAABABgAAAAAAFAAAAAAAAAAAAAAAAAAAAAAAAAAl2Qxl2Qxl2Qxl2Qxl2Qxl2QxAACXZDGXZDGXZDGXZDGXZDGXZDEAAJdkMZdkMZdkMZdkMZdkMZdkMQAAl2Qxl2Qxl2Qxl2Qxl2Qxl2QxAAA=",
  tiff: "SUkqAHgAAAARMWSXMWSXMWSXMWSXMWSXMWSXETFklzFklzFklzFklzFklzFklxExZJcxZJcxZJcxZJcxZJcxZJcRMWSXMWSXMWSXMWSXMWSXMWSXCAAIAAgASAAAAAEAAABIAAAAAQAAAExhdmM2MC4zMS4xMDIADgD+AAQAAQAAAAAAAAAAAQQAAQAAAAYAAAABAQQAAQAAAAQAAAACAQMAAwAAAFQAAAADAQMAAQAAAAWAAAAGAQMAAQAAAAIAAAARAQQAAQAAAAgAAAAVAQMAAQAAAAMAAAAWAQQAAQAAAK8BAAAXAQQAAQAAAEwAAAAaAQUAAQAAAFoAAAAbAQUAAQAAAGIAAAAoAQMAAQAAAAIAAAAxAQIADgAAAGoAAAAAAAAA",
};

function bytes(name: keyof typeof FIXTURE): Uint8Array {
  return new Uint8Array(Buffer.from(FIXTURE[name], "base64"));
}

/** A WebP header with dimensions and no picture. The converter cannot read it. */
function webpHeader(width: number, height: number): Uint8Array {
  const chunk = new Uint8Array(10);
  chunk[3] = 0x9d;
  chunk[4] = 0x01;
  chunk[5] = 0x2a;
  chunk[6] = width & 0xff;
  chunk[7] = (width >> 8) & 0xff;
  chunk[8] = height & 0xff;
  chunk[9] = (height >> 8) & 0xff;
  const payload = 4 + 8 + chunk.length;
  const out = new Uint8Array(8 + payload);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  out[4] = payload & 0xff;
  out[5] = (payload >> 8) & 0xff;
  out.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8);
  out[16] = chunk.length & 0xff;
  out[17] = (chunk.length >> 8) & 0xff;
  out.set(chunk, 20);
  return out;
}

describe("section image formats", () => {
  it("sniffs each accepted format and turns the ones browsers skip into PNG or JPEG", async () => {
    assert.equal(sniffSectionImage(bytes("png")), "png");
    assert.equal(sniffSectionImage(bytes("jpeg")), "jpeg");
    assert.equal(sniffSectionImage(bytes("webp")), "webp");
    assert.equal(sniffSectionImage(bytes("gif")), "gif");
    assert.equal(sniffSectionImage(bytes("bmp")), "bmp");
    assert.equal(sniffSectionImage(bytes("tiff")), "tiff");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="40" viewBox="0 0 600 40"><rect width="600" height="40"/></svg>`;
    assert.equal(sniffSectionImage(new TextEncoder().encode(svg)), "svg");
    for (const name of ["png", "jpeg", "gif", "bmp", "tiff"] as const) {
      const prepared = await prepareSectionImage(bytes(name));
      assert.equal(prepared.width, 6, name);
      assert.equal(prepared.height, 4, name);
      assert.ok(prepared.contentType === "image/png" || prepared.contentType === "image/jpeg", name);
      const magic = prepared.bytes.subarray(0, 3);
      const png = magic[0] === 0x89 && magic[1] === 0x50 && magic[2] === 0x4e;
      const jpeg = magic[0] === 0xff && magic[1] === 0xd8 && magic[2] === 0xff;
      assert.equal(png || jpeg, true, name);
    }
    const webp = await prepareSectionImage(bytes("webp"));
    assert.equal(webp.width, 6);
    assert.equal(webp.height, 4);
    assert.ok(webp.contentType === "image/png" || webp.contentType === "image/jpeg" || webp.contentType === "image/webp");
    const kept = await prepareSectionImage(webpHeader(4000, 600));
    assert.equal(kept.contentType, "image/webp");
    assert.equal(kept.width, 4000);
    assert.equal(kept.height, 600);
    assert.equal(sniffSectionImage(new TextEncoder().encode("%PDF-1.7\n")), null);
    await assert.rejects(
      () => prepareSectionImage(new TextEncoder().encode("%PDF-1.7\n")),
      /PNG, JPG, WebP, GIF, BMP, TIFF, or SVG/,
    );
  });

  it("strips scripts, event handlers, external refs, and foreignObject from SVG", async () => {
    const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="4000" height="600" viewBox="0 0 4000 600" onclick="alert(1)">
      <script>alert(1)</script>
      <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">no</div></foreignObject>
      <image href="https://example.test/a.png" xlink:href="https://example.test/b.png"/>
      <rect id="panel" href="#panel" width="4000" height="600"/>
    </svg>`;
    const clean = sanitizeSectionSvg(dirty);
    assert.equal(clean.width, 4000);
    assert.equal(clean.height, 600);
    assert.equal(/<script/i.test(clean.svg), false);
    assert.equal(/foreignObject/i.test(clean.svg), false);
    assert.equal(/onclick/i.test(clean.svg), false);
    assert.equal(/https:\/\//i.test(clean.svg), false);
    assert.match(clean.svg, /href="#panel"/);
    const prepared = await prepareSectionImage(new TextEncoder().encode(dirty));
    assert.equal(prepared.contentType, "image/svg+xml");
    assert.equal(prepared.width, 4000);
    assert.equal(prepared.height, 600);
    assert.equal(prepared.bytes.includes(Buffer.from("<script")), false);
  });

  it("reads LZW, Deflate, horizontal predictor, multi-strip, and big-endian TIFFs", async () => {
    const cases = [
      { name: "lzw", width: 48, height: 24, samples: 4, compression: 5, predictor: 1, little: true, rowsPerStrip: 24 },
      { name: "lzw-predictor", width: 40, height: 18, samples: 4, compression: 5, predictor: 2, little: true, rowsPerStrip: 18 },
      { name: "deflate", width: 30, height: 12, samples: 4, compression: 8, predictor: 1, little: true, rowsPerStrip: 12 },
      { name: "deflate-predictor", width: 24, height: 10, samples: 4, compression: 32946, predictor: 2, little: true, rowsPerStrip: 10 },
      { name: "multi-strip", width: 22, height: 17, samples: 4, compression: 5, predictor: 1, little: true, rowsPerStrip: 5 },
      { name: "big-endian", width: 36, height: 15, samples: 4, compression: 5, predictor: 2, little: false, rowsPerStrip: 4 },
    ];
    for (const item of cases) {
      const raw = variedRaster(item.width, item.height, item.samples);
      const tiff = syntheticTiff({ ...item, photo: 2, raw });
      assert.equal(sniffSectionImage(tiff), "tiff", item.name);
      const prepared = await prepareSectionImage(tiff);
      assert.equal(prepared.width, item.width, item.name);
      assert.equal(prepared.height, item.height, item.name);
      assert.equal(prepared.contentType, "image/png", item.name);
      const decoded = await decodeNoteImage(prepared.bytes, "image/png");
      assert.equal(decoded.rgba.length, raw.length, item.name);
      for (let i = 0; i < raw.length; i += 1) assert.equal(decoded.rgba[i], raw[i], `${item.name} ${i}`);
    }

    const rgb = blockRaster(32, 8, 3, [200, 10, 10], [10, 10, 200]);
    const rgbTiff = syntheticTiff({
      width: 32, height: 8, samples: 3, photo: 2, compression: 5, predictor: 1, little: true, rowsPerStrip: 8, raw: rgb,
    });
    const rgbOut = await decodeNoteImage((await prepareSectionImage(rgbTiff)).bytes, "image/jpeg");
    assert.ok(channelNear(rgbOut.rgba, 2, 0, 32, [200, 10, 10, 255], 8));
    assert.ok(channelNear(rgbOut.rgba, 29, 4, 32, [10, 10, 200, 255], 8));

    const gray = blockRaster(32, 8, 1, [30], [220]);
    const grayTiff = syntheticTiff({
      width: 32, height: 8, samples: 1, photo: 1, compression: 8, predictor: 2, little: true, rowsPerStrip: 3, raw: gray,
    });
    const grayOut = await decodeNoteImage((await prepareSectionImage(grayTiff)).bytes, "image/jpeg");
    assert.ok(channelNear(grayOut.rgba, 2, 2, 32, [30, 30, 30, 255], 8));
    assert.ok(channelNear(grayOut.rgba, 29, 5, 32, [220, 220, 220, 255], 8));

    const whiteIsZero = blockRaster(32, 8, 1, [30], [220]);
    const whiteTiff = syntheticTiff({
      width: 32, height: 8, samples: 1, photo: 0, compression: 32946, predictor: 1, little: false, rowsPerStrip: 8,
      raw: Uint8Array.from(whiteIsZero, (value) => 255 - value),
    });
    const whiteOut = await decodeNoteImage((await prepareSectionImage(whiteTiff)).bytes, "image/jpeg");
    assert.ok(channelNear(whiteOut.rgba, 2, 2, 32, [30, 30, 30, 255], 8));
    assert.ok(channelNear(whiteOut.rgba, 29, 5, 32, [220, 220, 220, 255], 8));
  });

  it("rejects a TIFF that decompresses past the picture, and leaves tiled or 16-bit alone", async () => {
    const bomb = syntheticTiff({
      width: 2, height: 2, samples: 3, photo: 2, compression: 8, predictor: 1, little: true, rowsPerStrip: 2,
      strips: [deflateSync(new Uint8Array(80_000))],
    });
    await assert.rejects(() => prepareSectionImage(bomb), /too large/);
    const lzwBomb = syntheticTiff({
      width: 1, height: 1, samples: 1, photo: 1, compression: 5, predictor: 1, little: true, rowsPerStrip: 1,
      strips: [lzwEncode(new Uint8Array(4_000))],
    });
    await assert.rejects(() => prepareSectionImage(lzwBomb), /too large/);
    const deep = syntheticTiff({
      width: 4, height: 4, samples: 1, photo: 1, compression: 1, predictor: 1, little: true, rowsPerStrip: 4,
      raw: new Uint8Array(16), bits: [16],
    });
    await assert.rejects(() => prepareSectionImage(deep), /Save that TIFF as a PNG/);
    const tiled = syntheticTiff({
      width: 4, height: 4, samples: 1, photo: 1, compression: 1, predictor: 1, little: true, rowsPerStrip: 4,
      raw: new Uint8Array(16), extra: [{ tag: 322, type: 3, count: 1, values: [4] }],
    });
    await assert.rejects(() => prepareSectionImage(tiled), /Save that TIFF as a PNG/);
  });
});

type TiffEntry = { tag: number; type: number; count: number; values: number[] };

function variedRaster(width: number, height: number, samples: number): Uint8Array {
  const raw = new Uint8Array(width * height * samples);
  for (let i = 0; i < raw.length; i += 1) raw[i] = (Math.imul(i + 1, 1103515245) + 12345) & 255;
  if (samples === 4) {
    for (let i = 3; i < raw.length; i += 4) raw[i] = (raw[i] ?? 0) < 128 ? 120 : 255;
  }
  return raw;
}

function blockRaster(width: number, height: number, samples: number, left: number[], right: number[]): Uint8Array {
  const raw = new Uint8Array(width * height * samples);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = x < width / 2 ? left : right;
      const at = (y * width + x) * samples;
      for (let c = 0; c < samples; c += 1) raw[at + c] = color[c] ?? 0;
    }
  }
  return raw;
}

function channelNear(rgba: Uint8Array, x: number, y: number, width: number, expect: number[], slack: number): boolean {
  const at = (y * width + x) * 4;
  return expect.every((value, channel) => Math.abs((rgba[at + channel] ?? 0) - value) <= slack);
}

function pushU16(out: number[], value: number, little: boolean) {
  if (little) out.push(value & 255, (value >> 8) & 255);
  else out.push((value >> 8) & 255, value & 255);
}

function pushU32(out: number[], value: number, little: boolean) {
  const bits = value >>> 0;
  if (little) out.push(bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255);
  else out.push((bits >>> 24) & 255, (bits >> 16) & 255, (bits >> 8) & 255, bits & 255);
}

/** TIFF LZW encoder. Code width grows when the next code reaches 512, 1024, or 2048. */
function lzwEncode(input: Uint8Array): Uint8Array {
  const dict = new Map<string, number>();
  let nextCode = 258;
  let codeSize = 9;
  const bytes: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  const write = (code: number) => {
    bitBuf = (bitBuf << codeSize) | code;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((bitBuf >> bitCount) & 255);
      bitBuf &= (1 << bitCount) - 1;
    }
  };
  const bump = () => {
    if (nextCode === 512 || nextCode === 1024 || nextCode === 2048) codeSize += 1;
  };
  const reset = () => {
    dict.clear();
    nextCode = 258;
    codeSize = 9;
  };
  write(256);
  if (input.length === 0) {
    write(257);
    if (bitCount > 0) bytes.push((bitBuf << (8 - bitCount)) & 255);
    return Uint8Array.from(bytes);
  }
  let ent = input[0] ?? 0;
  for (let i = 1; i < input.length; i += 1) {
    const sample = input[i] ?? 0;
    const key = `${ent},${sample}`;
    const found = dict.get(key);
    if (found != null) {
      ent = found;
      continue;
    }
    write(ent);
    dict.set(key, nextCode);
    nextCode += 1;
    ent = sample;
    if (nextCode === 4094) {
      write(256);
      reset();
    } else bump();
  }
  write(ent);
  nextCode += 1;
  if (nextCode === 4094) {
    write(256);
    codeSize = 9;
  } else bump();
  write(257);
  if (bitCount > 0) bytes.push((bitBuf << (8 - bitCount)) & 255);
  return Uint8Array.from(bytes);
}

function differenceSamples(raw: Uint8Array, width: number, height: number, samples: number): Uint8Array {
  const out = new Uint8Array(raw);
  const rowBytes = width * samples;
  for (let y = 0; y < height; y += 1) {
    const row = y * rowBytes;
    for (let x = rowBytes - 1; x >= samples; x -= 1) out[row + x] = ((out[row + x] ?? 0) - (out[row + x - samples] ?? 0)) & 255;
  }
  return out;
}

function syntheticTiff(opts: {
  width: number;
  height: number;
  samples: number;
  photo: number;
  compression: number;
  predictor: number;
  little: boolean;
  rowsPerStrip: number;
  raw?: Uint8Array;
  strips?: Uint8Array[];
  bits?: number[];
  extra?: TiffEntry[];
}): Uint8Array {
  const strips = opts.strips ?? compressedStrips(opts);
  const bits = opts.bits ?? Array.from({ length: opts.samples }, () => 8);
  const entries: TiffEntry[] = [
    { tag: 256, type: 4, count: 1, values: [opts.width] },
    { tag: 257, type: 4, count: 1, values: [opts.height] },
    { tag: 258, type: 3, count: bits.length, values: bits },
    { tag: 259, type: 3, count: 1, values: [opts.compression] },
    { tag: 262, type: 3, count: 1, values: [opts.photo] },
    { tag: 273, type: 4, count: strips.length, values: strips.map(() => 0) },
    { tag: 277, type: 3, count: 1, values: [opts.samples] },
    { tag: 278, type: 4, count: 1, values: [opts.rowsPerStrip] },
    { tag: 279, type: 4, count: strips.length, values: strips.map((strip) => strip.length) },
    { tag: 284, type: 3, count: 1, values: [1] },
  ];
  if (opts.predictor !== 1) entries.push({ tag: 317, type: 3, count: 1, values: [opts.predictor] });
  for (const extra of opts.extra ?? []) entries.push(extra);
  entries.sort((a, b) => a.tag - b.tag);
  return packTiff(entries, strips, opts.little);
}

function compressedStrips(opts: {
  width: number;
  height: number;
  samples: number;
  compression: number;
  predictor: number;
  rowsPerStrip: number;
  raw?: Uint8Array;
}): Uint8Array[] {
  const raw = opts.raw ?? new Uint8Array(opts.width * opts.height * opts.samples);
  const stored = opts.predictor === 2 ? differenceSamples(raw, opts.width, opts.height, opts.samples) : raw;
  const rowBytes = opts.width * opts.samples;
  const strips: Uint8Array[] = [];
  for (let y = 0; y < opts.height; y += opts.rowsPerStrip) {
    const rows = Math.min(opts.rowsPerStrip, opts.height - y);
    const slice = stored.subarray(y * rowBytes, (y + rows) * rowBytes);
    if (opts.compression === 5) strips.push(lzwEncode(slice));
    else if (opts.compression === 8 || opts.compression === 32946) strips.push(new Uint8Array(deflateSync(slice)));
    else strips.push(new Uint8Array(slice));
  }
  return strips;
}

function packTiff(entries: TiffEntry[], strips: Uint8Array[], little: boolean): Uint8Array {
  const unit = (type: number) => (type === 3 ? 2 : 4);
  const ifdStart = 8;
  let extraAt = ifdStart + 2 + entries.length * 12 + 4;
  const blobs: { at: number; entry: TiffEntry }[] = [];
  for (const entry of entries) {
    if (unit(entry.type) * entry.count > 4) {
      blobs.push({ at: extraAt, entry });
      extraAt += unit(entry.type) * entry.count;
    }
  }
  let cursor = extraAt;
  const offsets = entries.find((entry) => entry.tag === 273);
  if (offsets) {
    offsets.values = strips.map((strip) => {
      const at = cursor;
      cursor += strip.length;
      return at;
    });
  }
  const out: number[] = [];
  if (little) out.push(0x49, 0x49, 42, 0);
  else out.push(0x4d, 0x4d, 0, 42);
  pushU32(out, ifdStart, little);
  pushU16(out, entries.length, little);
  for (const entry of entries) {
    pushU16(out, entry.tag, little);
    pushU16(out, entry.type, little);
    pushU32(out, entry.count, little);
    const bytes = unit(entry.type) * entry.count;
    if (bytes <= 4) {
      const inline: number[] = [];
      for (const value of entry.values) {
        if (entry.type === 3) pushU16(inline, value, little);
        else pushU32(inline, value, little);
      }
      while (inline.length < 4) inline.push(0);
      out.push(...inline.slice(0, 4));
    } else {
      const blob = blobs.find((item) => item.entry === entry);
      pushU32(out, blob?.at ?? 0, little);
    }
  }
  pushU32(out, 0, little);
  for (const blob of blobs) {
    for (const value of blob.entry.values) {
      if (blob.entry.type === 3) pushU16(out, value, little);
      else pushU32(out, value, little);
    }
  }
  for (const strip of strips) for (const byte of strip) out.push(byte);
  return Uint8Array.from(out);
}
