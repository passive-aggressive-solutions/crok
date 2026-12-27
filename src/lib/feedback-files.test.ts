/**
 * Feedback files: attach, show with the note, and refuse size, quantity,
 * type, and another shop. Synthetic notes only.
 */
import { before, after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { installFileScan } from "./file-scan.ts";
import {
  deleteItem,
  getItem,
  setStatus,
  submitItem,
  type FeedbackViewer,
  type Query,
} from "./feedback-core.ts";
import { saveFeedbackFiles } from "./feedback-files.ts";
import {
  FEEDBACK_FILE_BYTES,
  FEEDBACK_FILE_EMPTY,
  FEEDBACK_FILE_MAX,
  FEEDBACK_FILE_TOO_BIG,
  FEEDBACK_FILE_TOO_MANY,
  FEEDBACK_FILE_TOTAL,
  FEEDBACK_FILE_TOTAL_MSG,
  FEEDBACK_FILE_TYPE,
  feedbackFileSizeError,
  feedbackFileView,
  planFeedbackFiles,
  removeFeedbackFile,
  sniffFeedbackFile,
  storeFeedbackFiles,
} from "./feedback-files-core.ts";
import { uploadMaxBytes } from "./upload-limit.ts";
import { MAX_FILES } from "./seeker/profile-core.ts";
import { sniffReceipt } from "./shared-import-files.ts";
import { sniffResume } from "./recruit-ats-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const viewer = (userId: string, shopId = "shop-1", isAdmin = false): FeedbackViewer => ({
  userId,
  shopId,
  isAdmin,
  name: "Ada North",
});
const ann = viewer("ann");
const bob = viewer("bob");
const boss = viewer("boss", "shop-1", true);
const other = viewer("zed", "shop-2");

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const PDF = new TextEncoder().encode("%PDF-1.4\n%synthetic\n");
const ZIP = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
const SECRET = "SYNTHETIC-CLIPPED-TOTAL";

function png(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return bytes;
}

describe("feedback file rules", () => {
  it("uses the shared one-request size, the stored-file quantity, and the mail total", () => {
    assert.equal(FEEDBACK_FILE_BYTES, uploadMaxBytes());
    assert.equal(FEEDBACK_FILE_BYTES, 8 * 1024 * 1024);
    assert.equal(FEEDBACK_FILE_MAX, MAX_FILES);
    assert.equal(FEEDBACK_FILE_MAX, 3);
    assert.equal(FEEDBACK_FILE_TOTAL, uploadMaxBytes() * 2);
    assert.match(read("src/lib/mail.ts"), /total > MAIL_ATTACH_MAX \* 2/);
    assert.equal(feedbackFileSizeError(0, { count: 0, bytes: 0 }), FEEDBACK_FILE_EMPTY);
    assert.equal(feedbackFileSizeError(FEEDBACK_FILE_BYTES + 1, { count: 0, bytes: 0 }), FEEDBACK_FILE_TOO_BIG);
    assert.equal(feedbackFileSizeError(1, { count: FEEDBACK_FILE_MAX, bytes: 0 }), FEEDBACK_FILE_TOO_MANY);
    assert.equal(feedbackFileSizeError(1, { count: 0, bytes: FEEDBACK_FILE_TOTAL }), FEEDBACK_FILE_TOTAL_MSG);
  });

  it("allows the receipt types, a Word file, and plain text, and refuses the rest", () => {
    const samples: [string, Uint8Array][] = [
      ["shot.png", PNG],
      ["shot.jpg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])],
      ["shot.gif", Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])],
      ["shot.webp", Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])],
      ["note.pdf", PDF],
    ];
    for (const [name, head] of samples) {
      assert.equal(sniffFeedbackFile(name, head), sniffReceipt(name, head), name);
    }
    assert.equal(sniffResume("note.docx", ZIP), "docx");
    assert.equal(sniffFeedbackFile("note.docx", ZIP), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    assert.equal(sniffFeedbackFile("log.txt", new TextEncoder().encode("line one\n")), "text/plain");
    assert.equal(sniffFeedbackFile("log.txt", Uint8Array.from([0x68, 0x00])), null);
    assert.equal(sniffFeedbackFile("page.html", new TextEncoder().encode("<p>no</p>")), null);
    assert.equal(sniffFeedbackFile("pic.svg", new TextEncoder().encode("<svg></svg>")), null);
    assert.equal(sniffFeedbackFile("run.exe", Uint8Array.from([0x4d, 0x5a, 0, 0])), null);
    assert.equal(sniffFeedbackFile("files.zip", ZIP), null);
    assert.equal(sniffFeedbackFile("shot.png", PDF), null);
    assert.throws(() => planFeedbackFiles({ count: 0, bytes: 0 }, [{ filename: "page.html", bytes: new TextEncoder().encode("<p>no</p>") }]), new RegExp(FEEDBACK_FILE_TYPE));
    assert.throws(() => planFeedbackFiles({ count: 0, bytes: 0 }, [{ filename: "run.exe", bytes: Uint8Array.from([0x4d, 0x5a]) }]), new RegExp(FEEDBACK_FILE_TYPE));
  });

  it("describes an image inline and any other file as a download, without the bytes", () => {
    const image = feedbackFileView({ id: "11111111-1111-4111-8111-111111111111", filename: "shot.png", contentType: "image/png", sizeBytes: PNG.length });
    assert.equal(image.image, true);
    assert.match(image.href, /^\/api\/feedback-file\?id=/);
    assert.equal(image.filename, "shot.png");
    assert.equal("bytes" in image, false);
    const pdf = feedbackFileView({ id: "22222222-2222-4222-8222-222222222222", filename: "note.pdf", contentType: "application/pdf", sizeBytes: PDF.length });
    assert.equal(pdf.image, false);
    assert.match(pdf.sizeLabel, /B|KB/);
    const board = read("src/components/feedback-board.tsx");
    const widget = read("src/components/feedback-widget.tsx");
    const view = read("src/components/feedback-files.tsx");
    assert.match(board, /FeedbackFileList/);
    assert.match(board, /whitespace-pre-wrap/);
    assert.match(widget, /FeedbackAttach/);
    assert.match(view, /onDrop=/);
    assert.match(view, /type="file"/);
    assert.match(view, /data-testid="feedback-file"/);
    assert.match(view, /<img/);
    const route = read("src/routes/api/feedback-file.ts");
    assert.match(route, /authorizeRoute\(/);
    assert.match(route, /openFeedbackFile/);
    assert.doesNotMatch(route, /console\.(log|info|debug|error)/);
    assert.equal(read("src/lib/feedback-core.ts").includes("f.data"), false);
    const sql = read("migrations/0202_feedback_files.sql");
    assert.match(sql, /create table if not exists feedback_files/);
    assert.doesNotMatch(sql, /alter table/i);
    assert.doesNotMatch(sql, /line_items/);
  });
});

describe("feedback file store", () => {
  let q: Query;

  before(async () => {
    installFileScan(async () => "clean");
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  after(() => installFileScan(null));

  it("stores a file with the note and leaves the bytes off the board", async () => {
    const note = await submitItem(q, ann, { kind: "bug", body: "The print total clips on a phone." });
    const text = new TextEncoder().encode(`phone clip\n${SECRET}\n`);
    const saved = await saveFeedbackFiles(q, ann, note.id, [
      { filename: "shot.png", bytes: PNG },
      { filename: "log.txt", bytes: text },
    ]);
    assert.equal(saved.body, "The print total clips on a phone.");
    assert.equal(saved.files.length, 2);
    const shot = saved.files.find((file) => file.filename === "shot.png");
    const log = saved.files.find((file) => file.filename === "log.txt");
    assert.equal(shot?.contentType, "image/png");
    assert.equal(shot?.sizeBytes, PNG.byteLength);
    assert.equal(log?.contentType, "text/plain");
    for (const file of saved.files) assert.equal("data" in file, false);
    const listed = JSON.stringify(await getItem(q, ann, note.id));
    assert.equal(listed.includes(SECRET), false);
    const opened = await (await import("./feedback-files-core.ts")).openFeedbackFile(q, ann, log!.id);
    assert.equal(new TextDecoder().decode(opened?.bytes), `phone clip\n${SECRET}\n`);
    assert.equal(feedbackFileView(shot!).image, true);
    assert.equal(feedbackFileView(log!).image, false);
  });

  it("refuses a file over 8 MB, a fourth file, and a pair that passes 16 MB", async () => {
    const note = await submitItem(q, ann, { kind: "bug", body: "Caps" });
    await assert.rejects(
      storeFeedbackFiles(q, ann, note.id, [{ filename: "big.png", bytes: png(FEEDBACK_FILE_BYTES + 1) }]),
      new RegExp(FEEDBACK_FILE_TOO_BIG),
    );
    assert.equal((await getItem(q, ann, note.id)).files.length, 0);
    const small = { filename: "a.png", bytes: PNG };
    await storeFeedbackFiles(q, ann, note.id, [small, { filename: "b.png", bytes: PNG }, { filename: "c.png", bytes: PNG }]);
    await assert.rejects(
      storeFeedbackFiles(q, ann, note.id, [{ filename: "d.png", bytes: PNG }]),
      new RegExp(FEEDBACK_FILE_TOO_MANY),
    );
    assert.equal((await getItem(q, ann, note.id)).files.length, 3);
    const wide = await submitItem(q, bob, { kind: "feature", body: "Wide" });
    await storeFeedbackFiles(q, bob, wide.id, [
      { filename: "one.png", bytes: png(FEEDBACK_FILE_BYTES) },
      { filename: "two.png", bytes: png(FEEDBACK_FILE_BYTES) },
    ]);
    await assert.rejects(
      storeFeedbackFiles(q, bob, wide.id, [{ filename: "three.txt", bytes: new TextEncoder().encode("x") }]),
      new RegExp(FEEDBACK_FILE_TOTAL_MSG),
    );
    assert.equal((await getItem(q, bob, wide.id)).files.length, 2);
  });

  it("refuses a rejected type and an infected file, and stores nothing", async () => {
    const note = await submitItem(q, ann, { kind: "bug", body: "Types" });
    await assert.rejects(
      saveFeedbackFiles(q, ann, note.id, [{ filename: "page.html", bytes: new TextEncoder().encode("<p>no</p>") }]),
      new RegExp(FEEDBACK_FILE_TYPE),
    );
    await assert.rejects(
      saveFeedbackFiles(q, ann, note.id, [{ filename: "run.exe", bytes: Uint8Array.from([0x4d, 0x5a, 0, 0]) }]),
      new RegExp(FEEDBACK_FILE_TYPE),
    );
    let scanned = 0;
    installFileScan(async () => {
      scanned += 1;
      return "infected";
    });
    await assert.rejects(saveFeedbackFiles(q, ann, note.id, [{ filename: "shot.png", bytes: PNG }]), /rejected|threat|virus/i);
    installFileScan(async () => "clean");
    assert.equal(scanned, 1);
    assert.equal((await getItem(q, ann, note.id)).files.length, 0);
  });

  it("keeps the file in the author's shop and hides it from another shop", async () => {
    const note = await submitItem(q, ann, { kind: "bug", body: "Shop one only" });
    const saved = await saveFeedbackFiles(q, ann, note.id, [{ filename: "shot.png", bytes: PNG }]);
    const fileId = saved.files[0]!.id;
    const { openFeedbackFile } = await import("./feedback-files-core.ts");
    assert.equal(await openFeedbackFile(q, other, fileId), null);
    await assert.rejects(saveFeedbackFiles(q, other, note.id, [{ filename: "other.png", bytes: PNG }]), /shop|author|New/i);
    await assert.rejects(removeFeedbackFile(q, other, note.id, fileId), /shop|author|New/i);
    assert.equal((await getItem(q, ann, note.id)).files.length, 1);
    await assert.rejects(
      q(
        `insert into feedback_files (item_id, shop_id, user_id, filename, content_type, size_bytes, data)
         values ($1::uuid, 'shop-2', 'zed', 'x.png', 'image/png', $2, $3)`,
        [note.id, PNG.byteLength, Buffer.from(PNG)],
      ),
      /not on this shop/i,
    );
    const planned = await setStatus(q, boss, { id: note.id, status: "planned" });
    assert.equal(planned.files.length, 1);
    await assert.rejects(removeFeedbackFile(q, ann, note.id, fileId), /New/);
    const cleared = await removeFeedbackFile(q, boss, note.id, fileId);
    assert.equal(cleared.files.length, 0);
  });

  it("drops the file when the note is deleted, and the database caps a fourth insert", async () => {
    const note = await submitItem(q, ann, { kind: "feature", body: "Gone with the note" });
    await storeFeedbackFiles(q, ann, note.id, [
      { filename: "a.png", bytes: PNG },
      { filename: "b.png", bytes: PNG },
      { filename: "c.png", bytes: PNG },
    ]);
    await assert.rejects(
      q(
        `insert into feedback_files (item_id, shop_id, user_id, filename, content_type, size_bytes, data)
         values ($1::uuid, 'shop-1', 'ann', 'd.png', 'image/png', $2, $3)`,
        [note.id, PNG.byteLength, Buffer.from(PNG)],
      ),
      /3 files/,
    );
    await deleteItem(q, ann, { id: note.id });
    const left = await q<{ n: number }>(`select count(*)::int as n from feedback_files where item_id = $1::uuid`, [note.id]);
    assert.equal(Number(left[0]?.n ?? 0), 0);
  });
});
