import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { encode as encodeJpeg } from "jpeg-js";
import { PGlite } from "@electric-sql/pglite";
import { PUBLISHED_REVISION_LOCK } from "./accepted-estimate-lock.ts";
import {
  NOTE_IMAGE_LIBRARY_MAX,
  NOTE_IMAGE_LONG_EDGE,
  NOTE_IMAGE_MAX_BYTES,
  fittedEdge,
  noteImageMatches,
  validateNoteImageUpload,
} from "./note-image-core.ts";
import { prepareNoteImage, preparePrintBadge, scaleRaster } from "./note-image-process.ts";
import {
  applyMoveLineNote,
  insertShopImage,
  listShopImages,
  shopImageBytes,
  shopImageFor,
} from "./note-images-db.ts";
import {
  appendSectionNote,
  canManageNoteLibrary,
  imageToken,
  insertNoteToken,
  itemizedSectionLead,
  notePlainText,
  parseNoteBlocks,
  planMoveLineNote,
  scheduleNoteOrder,
} from "./proposal-notes-core.ts";

describe("proposal section notes", () => {
  it("prints section notes before lines only when the section flag is on", () => {
    const section = {
      name: "Controls",
      description: "1. Pull the feeder.\n2. Label the panel.",
      proposalNotes: false,
    };
    const lines = [
      { description: "Engineering", notes: "" },
      { description: "Startup", notes: "Stay with this line." },
    ];
    const off = scheduleNoteOrder(section, lines);
    assert.equal(off.lead, "");
    assert.equal(itemizedSectionLead(section), "");
    assert.deepEqual(off.lines.map((line) => line.description), ["Engineering", "Startup"]);
    assert.equal(off.lines[1]?.notes, "Stay with this line.");
    const on = scheduleNoteOrder({ ...section, proposalNotes: true }, lines);
    assert.equal(on.lead, section.description);
    assert.ok(on.lead.length > 0);
    assert.equal(on.lines[0]?.description, "Engineering");
    assert.notEqual(on.lead, on.lines[0]?.description);
  });

  it("keeps paragraphs and numbered and lettered lists, and does not treat tags as markup", () => {
    const blocks = parseNoteBlocks(
      "Scope for this section.\n\n1. First step\n2. Second step\n\na. Letter one\nb. Letter two\n\n<script>alert(1)</script>",
    );
    assert.equal(blocks[0]?.kind, "paragraph");
    assert.equal(blocks[1]?.kind, "list");
    assert.equal(blocks[1] && blocks[1].kind === "list" ? blocks[1].marker : "", "number");
    assert.equal(blocks[1] && blocks[1].kind === "list" ? blocks[1].items.length : 0, 2);
    assert.equal(blocks[2] && blocks[2].kind === "list" ? blocks[2].marker : "", "letter");
    const plain = notePlainText(blocks);
    assert.match(plain, /Scope for this section/);
    assert.match(plain, /First step/);
    assert.match(plain, /Letter two/);
    assert.match(plain, /<script>alert\(1\)<\/script>/);
    assert.equal(blocks.some((block) => block.kind !== "paragraph" && block.kind !== "list"), false);
    const withImage = parseNoteBlocks(`Lead\n${imageToken(4, "medium", "Panel <b>shot</b>")}`);
    const image = withImage.flatMap((block) => block.kind === "paragraph" ? block.inlines : []).find((part) => part.kind === "image");
    assert.equal(image && image.kind === "image" ? image.image.id : 0, 4);
    assert.equal(image && image.kind === "image" ? image.image.caption : "", "Panel <b>shot</b>");
  });

  it("moves a line note onto the section and clears that line", () => {
    const fromNotes = planMoveLineNote({
      sectionNotes: "Already there.",
      lineNotes: "1. Demo scope\na. Keep access",
      lineDescription: "Engineering",
    });
    assert.ok(!("error" in fromNotes));
    if ("error" in fromNotes) return;
    assert.equal(fromNotes.moved, "notes");
    assert.equal(fromNotes.lineNotes, "");
    assert.equal(fromNotes.lineDescription, "Engineering");
    assert.match(fromNotes.sectionNotes, /Already there\.\n\n1\. Demo scope/);
    const fromDescription = planMoveLineNote({
      sectionNotes: "",
      lineNotes: "  ",
      lineDescription: "Long scope between the lines",
    });
    assert.ok(!("error" in fromDescription));
    if ("error" in fromDescription) return;
    assert.equal(fromDescription.moved, "description");
    assert.equal(fromDescription.lineDescription, "");
    assert.equal(fromDescription.sectionNotes, "Long scope between the lines");
    assert.throws(() => appendSectionNote("x".repeat(3990), "y".repeat(20)), /4000/);
    const placed = insertNoteToken("Lead", 4, imageToken(2, "small"));
    assert.match(placed.text, /Lead \[\[img:2\|small\]\]/);
  });

  it("lets an owner, chief estimator, project manager, or estimate admin change the library", () => {
    const edit = { access: { estimate: "edit" } };
    assert.equal(canManageNoteLibrary({ ...edit, role: "estimator" }), false);
    assert.equal(canManageNoteLibrary({ ...edit, role: "admin" }), false);
    assert.equal(canManageNoteLibrary({ role: "admin", access: { estimate: "admin" } }), true);
    assert.equal(canManageNoteLibrary({ ...edit, role: "project manager" }), true);
    assert.equal(canManageNoteLibrary({ ...edit, role: "chief_estimator" }), true);
    assert.equal(canManageNoteLibrary({ role: "admin", access: { estimate: "view" } }), false);
    assert.equal(canManageNoteLibrary({ isOwner: true }), true);
    assert.equal(canManageNoteLibrary({ isDeveloper: true }), true);
    assert.equal(canManageNoteLibrary({ role: "owner", access: { estimate: "edit" } }), true);
    assert.equal(canManageNoteLibrary({ role: "developer", access: { estimate: "edit" } }), true);
    assert.equal(canManageNoteLibrary({ role: "viewer", access: { estimate: "view" } }), false);
  });
});

describe("note image uploads", () => {
  it("refuses an empty file, a non-image, and a file over the shared cap", () => {
    assert.throws(() => validateNoteImageUpload(new Uint8Array()), /empty/);
    assert.throws(() => validateNoteImageUpload(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), /PNG, JPG, or WebP/);
    assert.throws(() => validateNoteImageUpload(new Uint8Array(NOTE_IMAGE_MAX_BYTES + 1)), /over/);
    assert.equal(fittedEdge(4000, 1000, NOTE_IMAGE_LONG_EDGE).width, NOTE_IMAGE_LONG_EDGE);
    assert.equal(noteImageMatches({ name: "Panel", tags: "gear room" }, "gear"), true);
    assert.equal(noteImageMatches({ name: "Panel", tags: "gear room" }, "valve"), false);
  });

  it("downscales a wide image, drops a fake EXIF block, and shrinks a print badge", async () => {
    const wide = {
      width: 2400,
      height: 800,
      data: new Uint8Array(2400 * 800 * 4).fill(255),
    };
    const jpeg = encodeJpeg(wide, 80);
    const app1 = Buffer.from("Exif\0\0FAKE-NOTE-IMAGE", "ascii");
    const payload = Buffer.concat([
      jpeg.data.subarray(0, 2),
      Buffer.from([0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255]),
      app1,
      jpeg.data.subarray(2),
    ]);
    assert.match(payload.toString("latin1"), /FAKE-NOTE-IMAGE/);
    const prepared = await prepareNoteImage(payload, "image/jpeg");
    assert.ok(prepared.width <= NOTE_IMAGE_LONG_EDGE);
    assert.ok(prepared.height < 800);
    assert.equal(prepared.bytes.toString("latin1").includes("FAKE-NOTE-IMAGE"), false);
    assert.ok(prepared.thumb.length < prepared.bytes.length);
    const badge = await preparePrintBadge(payload, "image/jpeg");
    assert.ok(badge.bytes.length < payload.length / 5);
    const scaled = scaleRaster({ width: 10, height: 4, rgba: new Uint8Array(10 * 4 * 4).fill(10) }, 5);
    assert.deepEqual([scaled.width, scaled.height], [5, 2]);
  });
});

describe("shop image library isolation", () => {
  const pg = new PGlite();
  const q = {
    query: async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows,
  };

  after(async () => {
    await pg.close();
  });

  it("a person in shop A cannot list or read shop B images, and a locked estimate cannot take a moved note", async () => {
    await pg.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null default '',
        role text not null default 'estimator'
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null default '',
        status text not null default 'estimate',
        bid_state text
      );
      create table estimate_sections (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        name text not null default '',
        description text not null default '',
        proposal_notes boolean not null default false,
        locked boolean not null default false
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        description text not null default '',
        line_notes text not null default '',
        estimate_section_id int,
        purchased boolean not null default false
      );
      create table shop_images (
        id bigserial primary key,
        shop_id text not null,
        name text not null,
        tags text not null default '',
        default_size text not null default 'medium',
        default_caption text not null default '',
        content_type text not null,
        byte_size integer not null,
        width integer not null,
        height integer not null,
        data bytea not null,
        thumb bytea not null,
        thumb_type text not null default 'image/jpeg',
        in_library boolean not null default false,
        created_by text not null default ''
      );
      create table estimate_note_attachments (
        id bigserial primary key,
        shop_id text not null,
        project_id int not null,
        section_id int not null,
        image_id bigint not null,
        caption text not null default '',
        sort_order int not null default 0
      );
    `);
    const pixel = Buffer.from(encodeJpeg({ width: 2, height: 2, data: new Uint8Array(16).fill(200) }, 70).data);
    const shopA = await insertShopImage(q, {
      shopId: "shop-a",
      name: "Panel",
      tags: "gear",
      defaultSize: "small",
      defaultCaption: "",
      contentType: "image/jpeg",
      byteSize: pixel.length,
      width: 2,
      height: 2,
      data: pixel,
      thumb: pixel,
      thumbType: "image/jpeg",
      inLibrary: true,
      createdBy: "ada",
    });
    const shopB = await insertShopImage(q, {
      shopId: "shop-b",
      name: "Secret",
      tags: "other",
      defaultSize: "full",
      defaultCaption: "hidden",
      contentType: "image/jpeg",
      byteSize: pixel.length,
      width: 2,
      height: 2,
      data: pixel,
      thumb: pixel,
      thumbType: "image/jpeg",
      inLibrary: true,
      createdBy: "bee",
    });
    const listed = await listShopImages(q, "shop-a", true);
    assert.deepEqual(listed.map((row) => row.id), [shopA]);
    assert.equal(listed.some((row) => row.name === "Secret"), false);
    assert.equal(await shopImageFor(q, "shop-a", shopB), null);
    assert.equal(await shopImageBytes(q, "shop-a", shopB, "full"), null);
    assert.ok(await shopImageBytes(q, "shop-a", shopA, "thumb"));

    await q.query(
      `insert into projects (id, user_id, number, status, bid_state) values (1, 'shop-a', 'S-1', 'estimate', 'draft')`,
    );
    await q.query(
      `insert into estimate_sections (id, user_id, project_id, description) values (1, 'shop-a', 1, '')`,
    );
    await q.query(
      `insert into line_items (id, user_id, project_id, description, line_notes, estimate_section_id)
       values (1, 'shop-a', 1, 'Engineering', '1. Pull wire', 1)`,
    );
    const moved = await applyMoveLineNote(q, { userId: "shop-a", projectId: 1, sectionId: 1, lineId: 1 });
    assert.match(moved.sectionNotes, /Pull wire/);
    const after = await q.query<{ line_notes: string; proposal_notes: boolean }>(
      `select li.line_notes, s.proposal_notes
         from line_items li join estimate_sections s on s.id = li.estimate_section_id
        where li.id = 1`,
    );
    assert.equal(after[0]?.line_notes, "");
    assert.equal(after[0]?.proposal_notes, true);

    for (let i = 0; i < NOTE_IMAGE_LIBRARY_MAX - 1; i += 1) {
      await insertShopImage(q, {
        shopId: "shop-a",
        name: `Extra ${i}`,
        tags: "",
        defaultSize: "small",
        defaultCaption: "",
        contentType: "image/jpeg",
        byteSize: pixel.length,
        width: 2,
        height: 2,
        data: pixel,
        thumb: pixel,
        thumbType: "image/jpeg",
        inLibrary: true,
        createdBy: "ada",
      });
    }
    await assert.rejects(
      () => insertShopImage(q, {
        shopId: "shop-a",
        name: "One too many",
        tags: "",
        defaultSize: "small",
        defaultCaption: "",
        contentType: "image/jpeg",
        byteSize: pixel.length,
        width: 2,
        height: 2,
        data: pixel,
        thumb: pixel,
        thumbType: "image/jpeg",
        inLibrary: true,
        createdBy: "ada",
      }),
      /24/,
    );
    await q.query(`update projects set bid_state = 'published' where id = 1`);
    await q.query(`update line_items set line_notes = 'again' where id = 1`);
    await assert.rejects(
      () => applyMoveLineNote(q, { userId: "shop-a", projectId: 1, sectionId: 1, lineId: 1 }),
      new RegExp(PUBLISHED_REVISION_LOCK),
    );
  });

  it("registers the library on the company export path", () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0222_proposal_section_notes.sql"), "utf8");
    assert.match(sql, /proposal_notes boolean not null default false/);
    assert.match(sql, /create table if not exists shop_images/);
    assert.match(sql, /shop_id text not null/);
    assert.match(sql, /data bytea not null/);
    assert.match(sql, /estimate_note_attachments/);
    assert.equal(NOTE_IMAGE_LIBRARY_MAX, 24);
  });
});
