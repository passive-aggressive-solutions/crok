/**
 * Phone uploads travel as base64. HEIC is always converted to JPEG.
 * A file over the one-request cap is sent in pieces. The shop cap is 8 MB.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  FUNCTION_BODY_LIMIT,
  UPLOAD_CHUNK_BYTES,
  base64Length,
  fitsFunctionBody,
  jpegOrientation,
  orientedDraw,
  postBodyBytes,
  shelfPostPlan,
  shelfRejectMessage,
  uploadChunkCount,
} from "./file-b64.ts";
import { FILE_MAX_BYTES, SHELF_FILE_MAX_BYTES, contentTypeForName, requestMaxBytes, shelfUploadLimits } from "./upload-limit.ts";

const tight = { requestMax: 3_200_000, fileMax: FILE_MAX_BYTES };
const shop = { requestMax: FILE_MAX_BYTES, fileMax: FILE_MAX_BYTES };

const src = (rel: string) => readFileSync(join(import.meta.dirname, rel), "utf8");

function exifJpeg(orientation: number): Uint8Array {
  const tiff = [
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
    orientation & 0xff, (orientation >> 8) & 0xff, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ];
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (len >> 8) & 0xff, len & 0xff, ...payload, 0xff, 0xd9]);
}

describe("upload body stays under the shop cap", () => {
  it("the one-request cap is 8 MB, and a chunk stays under 4.5 MB of JSON", () => {
    assert.equal(requestMaxBytes(), FILE_MAX_BYTES);
    assert.ok(postBodyBytes(UPLOAD_CHUNK_BYTES) < FUNCTION_BODY_LIMIT);
    assert.equal(fitsFunctionBody(UPLOAD_CHUNK_BYTES), true);
    const photo = 3_400_000;
    assert.ok(base64Length(photo) > FUNCTION_BODY_LIMIT - 2_048);
    assert.equal(fitsFunctionBody(photo, 3_200_000), false);
  });

  it("shrinks a photo only when it is over the one-request cap", () => {
    assert.equal(shelfPostPlan({ size: 4_800_000, type: "image/jpeg", name: "receipt.jpg" }, tight), "shrink");
    assert.equal(shelfPostPlan({ size: 3_400_000, type: "image/jpeg", name: "IMG_2044.jpg" }, tight), "shrink");
    assert.equal(shelfPostPlan({ size: 800_000, type: "image/jpeg", name: "small.jpg" }, tight), "send");
    assert.equal(shelfPostPlan({ size: 4_800_000, type: "image/jpeg", name: "receipt.jpg" }, shop), "send");
    assert.equal(shelfPostPlan({ size: 4_800_000, type: "image/jpeg", name: "receipt.jpg" }), "send");
  });

  it("converts HEIC even when the file is already small", () => {
    assert.equal(shelfPostPlan({ size: 200_000, type: "", name: "receipt.heic" }, tight), "shrink");
    assert.equal(shelfPostPlan({ size: 200_000, type: "image/heif", name: "a.HEIF" }, shop), "shrink");
    assert.equal(shelfPostPlan({ size: 200_000, type: "image/jpeg", name: "a.jpg" }, tight), "send");
  });

  it("sends a large PDF in pieces only when the one-request cap is smaller than the file", () => {
    const pdf = { size: 4_800_000, type: "application/pdf", name: "receipt.pdf" };
    assert.equal(shelfPostPlan(pdf, tight), "chunk");
    assert.equal(shelfPostPlan(pdf, shop), "send");
    assert.equal(shelfPostPlan(pdf), "send");
    assert.equal(uploadChunkCount(pdf.size), 4);
    assert.ok(postBodyBytes(UPLOAD_CHUNK_BYTES) < FUNCTION_BODY_LIMIT);
    const huge = { size: 9_000_000, type: "application/pdf", name: "huge.pdf" };
    assert.equal(shelfPostPlan(huge, tight), "reject");
    assert.equal(shelfPostPlan(huge), "reject");
    assert.match(shelfRejectMessage(huge, tight), /8 MB/);
    const zip = { size: 4_000_000, type: "application/zip", name: "dump.zip" };
    assert.equal(shelfPostPlan(zip, tight), "chunk");
    assert.equal(shelfPostPlan(zip), "send");
  });
});

describe("estimate files can be 100 MB and still travel in pieces", () => {
  it("chunks a drawing up to 100 MB and refuses one byte more", () => {
    const shelf = shelfUploadLimits();
    assert.equal(shelf.requestMax, FILE_MAX_BYTES);
    assert.equal(shelf.fileMax, SHELF_FILE_MAX_BYTES);
    assert.equal(SHELF_FILE_MAX_BYTES, 100 * 1024 * 1024);
    const drawing = { size: 50 * 1024 * 1024, type: "application/pdf", name: "drawings.pdf" };
    assert.equal(shelfPostPlan(drawing, shelf), "chunk");
    assert.equal(shelfPostPlan({ ...drawing, size: SHELF_FILE_MAX_BYTES, name: "max.pdf" }, shelf), "chunk");
    const over = { ...drawing, size: SHELF_FILE_MAX_BYTES + 1, name: "over.pdf" };
    assert.equal(shelfPostPlan(over, shelf), "reject");
    assert.match(shelfRejectMessage(over, shelf), /100 MB/);
    const chunks = src("./file-chunks.ts");
    assert.match(chunks, /SHELF_FILE_MAX_BYTES/);
    assert.match(chunks, /File is over 8 MB/);
    assert.match(chunks, /File is over 100 MB/);
    const jobs = src("./jobs.ts");
    assert.match(jobs, /SHELF_FILE_MAX_BYTES/);
    assert.match(jobs, /requireCleanUpload|storeShopFile/);
    const shelfUi = src("../components/attachments.tsx");
    assert.match(shelfUi, /shelfUploadLimits/);
    assert.match(shelfUi, /Files up to 100 MB/);
    assert.match(shelfUi, /finishShelfUpload/);
  });
});

describe("stored HEIC is not served as JPEG", () => {
  it("names heic and heif for what they are", () => {
    assert.equal(contentTypeForName("IMG_2044.HEIC"), "image/heic");
    assert.equal(contentTypeForName("photo.heif"), "image/heif");
    assert.equal(contentTypeForName("photo.jpg"), "image/jpeg");
    assert.equal(contentTypeForName("receipt.pdf"), "application/pdf");
  });
});

describe("EXIF orientation stays readable", () => {
  it("reads the orientation tag phones write", () => {
    assert.equal(jpegOrientation(exifJpeg(6)), 6);
    assert.equal(jpegOrientation(exifJpeg(1)), 1);
    assert.equal(jpegOrientation(exifJpeg(8)), 8);
    assert.equal(jpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), 1);
    assert.equal(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), 1);
  });

  it("orientation 6 swaps a landscape sensor into portrait and caps the long edge", () => {
    const upright = orientedDraw(1, 800, 600, 2400);
    assert.deepEqual([upright.width, upright.height], [800, 600]);
    assert.deepEqual(upright.transform, [1, 0, 0, 1, 0, 0]);
    const phone = orientedDraw(6, 4000, 3000, 2400);
    assert.equal(Math.max(phone.width, phone.height), 2400);
    assert.ok(phone.height > phone.width, "portrait after a 90° clockwise tag");
    assert.deepEqual(phone.transform, [0, 1, -1, 0, phone.height, 0]);
  });
});

describe("HEIC conversion", () => {
  it("tries an open converter before the refusal sentence", () => {
    const file = src("./file-b64.ts");
    assert.match(file, /import\("heic2any"\)/);
    assert.match(file, /This HEIC photo could not be converted in this browser\. Export a JPEG and try again\./);
  });
});

describe("receipt and shelf uploads use the shrink helper", () => {
  it("expense and the shelf prepare the file and can send a PDF in pieces", () => {
    const expense = src("../routes/expense.tsx");
    assert.match(expense, /prepareShelfUpload\(/);
    assert.match(expense, /startFileUpload\(/);
    assert.match(expense, /finishExpenseUpload\(/);
    assert.doesNotMatch(expense, /fileToBase64\(file\)/);
    const shelf = src("../components/attachments.tsx");
    assert.match(shelf, /prepareShelfUpload\(/);
    assert.match(shelf, /startFileUpload\(/);
    assert.match(shelf, /finishShelfUpload\(/);
    assert.doesNotMatch(shelf, /await file\.arrayBuffer\(\)/);
    const ingest = src("./ingest.ts");
    assert.match(ingest, /contentTypeForName/);
    assert.match(ingest, /requestMaxBytes\(\)/);
  });
});
