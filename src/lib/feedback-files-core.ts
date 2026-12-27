/**
 * Files on a feedback note. Rules only: size, quantity, type, and the SQL
 * that stores bytes already accepted by the virus scan.
 *
 * Size is the shared one-request cap (`uploadMaxBytes`, 8 MB): resumes, mail,
 * and receipts. A comment is one file in one request, so it does not use the
 * 100 MB estimate shelf.
 * Quantity is the stored-file cap on one record (`MAX_FILES` in the seeker
 * profile, 3). That is tighter than mail's 10 uploads.
 * Together they stay under mail's send total (`MAIL_ATTACH_MAX * 2`, 16 MB).
 * Types are the receipt sniff (PNG, JPG, GIF, WebP, PDF), a Word .docx the
 * resume sniff already allows, and plain text.
 */
import { uploadMaxBytes, uploadMaxLabel } from "./upload-limit.ts";
import { FeedbackError, cleanId, getItem, type FeedbackViewer, type Query } from "./feedback-core.ts";

export const FEEDBACK_FILE_BYTES = uploadMaxBytes();
export const FEEDBACK_FILE_MAX = 3;
export const FEEDBACK_FILE_TOTAL = uploadMaxBytes() * 2;
export const FEEDBACK_FILE_B64_MAX = Math.ceil(FEEDBACK_FILE_BYTES / 3) * 4;

export const FEEDBACK_FILE_TOO_BIG = `That file is over ${uploadMaxLabel()}.`;
export const FEEDBACK_FILE_TOO_MANY = `A note can have ${FEEDBACK_FILE_MAX} files.`;
export const FEEDBACK_FILE_TOTAL_MSG = "Files on a note stay under 16 MB together.";
export const FEEDBACK_FILE_TYPE = "Use a PNG, JPG, GIF, WebP, PDF, text, or Word file.";
export const FEEDBACK_FILE_EMPTY = "That file is empty.";
export const FEEDBACK_FILE_ADD = "Only the author can add a file, and only while it is New.";
export const FEEDBACK_FILE_REMOVE = "Only the author can remove a file, and only while it is New.";
export const FEEDBACK_FILE_MISSING = "That file is not on your shop's board.";
export const FEEDBACK_FILE_ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.docx";

const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type FeedbackRoom = { count: number; bytes: number };

export type FeedbackUpload = { filename: string; bytes: Uint8Array };

export type PreparedFeedbackFile = {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
};

export function cleanFeedbackFilename(name: string): string {
  const base = String(name ?? "").split(/[/\\]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const stripped = base.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  const clean = stripped.replace(/[^\w.\- ()]/g, "_").slice(0, 180);
  return clean || "file";
}

function extension(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function isPlainText(bytes: Uint8Array): boolean {
  if (!bytes.byteLength) return false;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const c = bytes[i] ?? 0;
    if (c === 9 || c === 10 || c === 13) continue;
    if (c >= 32 && c !== 127) continue;
    return false;
  }
  return true;
}

/**
 * What the file really is. The browser-sent type is ignored.
 * Images and PDF match the receipt sniff. Word matches the resume sniff.
 */
export function sniffFeedbackFile(filename: string, head: Uint8Array): string | null {
  const ext = extension(filename);
  const jpeg = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const png = head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const gif = head.length >= 3 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46;
  const webp =
    head.length >= 12 &&
    head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
    head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;
  const pdf = head.length >= 5 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d;
  const zip = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if ((ext === "jpg" || ext === "jpeg") && jpeg) return "image/jpeg";
  if (ext === "png" && png) return "image/png";
  if (ext === "gif" && gif) return "image/gif";
  if (ext === "webp" && webp) return "image/webp";
  if (ext === "pdf" && pdf) return "application/pdf";
  if (ext === "docx" && zip) return WORD_TYPE;
  if (ext === "txt" && isPlainText(head)) return "text/plain";
  return null;
}

/** A size or count problem before the bytes are read. Null when the room can take it. */
export function feedbackFileSizeError(size: number, room: FeedbackRoom): string | null {
  if (room.count >= FEEDBACK_FILE_MAX) return FEEDBACK_FILE_TOO_MANY;
  if (size <= 0) return FEEDBACK_FILE_EMPTY;
  if (size > FEEDBACK_FILE_BYTES) return FEEDBACK_FILE_TOO_BIG;
  if (room.bytes + size > FEEDBACK_FILE_TOTAL) return FEEDBACK_FILE_TOTAL_MSG;
  return null;
}

/** Type, size, and room. The returned name is the one we store. */
export function reviewFeedbackFile(
  name: string,
  size: number,
  bytes: Uint8Array,
  room: FeedbackRoom,
): { filename: string; contentType: string } | { error: string } {
  const sizeError = feedbackFileSizeError(size, room) ?? feedbackFileSizeError(bytes.byteLength, room);
  if (sizeError) return { error: sizeError };
  if (size !== bytes.byteLength) return { error: FEEDBACK_FILE_TYPE };
  const filename = cleanFeedbackFilename(name);
  const contentType = sniffFeedbackFile(filename, bytes);
  if (!contentType) return { error: FEEDBACK_FILE_TYPE };
  return { filename, contentType };
}

export function planFeedbackFiles(room: FeedbackRoom, incoming: FeedbackUpload[]): PreparedFeedbackFile[] {
  const out: PreparedFeedbackFile[] = [];
  let count = room.count;
  let bytes = room.bytes;
  for (const file of incoming) {
    const checked = reviewFeedbackFile(file.filename, file.bytes.byteLength, file.bytes, { count, bytes });
    if ("error" in checked) throw new FeedbackError(checked.error);
    out.push({ filename: checked.filename, contentType: checked.contentType, bytes: file.bytes });
    count += 1;
    bytes += file.bytes.byteLength;
  }
  return out;
}

export function feedbackFileHref(id: string): string {
  return `/api/feedback-file?id=${encodeURIComponent(id)}`;
}

export function feedbackFileIsImage(contentType: string): boolean {
  return contentType === "image/png" || contentType === "image/jpeg" || contentType === "image/gif" || contentType === "image/webp";
}

/** How a file sits with the note: an image inline, anything else as a download. No bytes. */
export function feedbackFileView(file: { id: string; filename: string; contentType: string; sizeBytes: number }): {
  href: string;
  image: boolean;
  filename: string;
  sizeLabel: string;
} {
  return {
    href: feedbackFileHref(file.id),
    image: feedbackFileIsImage(file.contentType),
    filename: file.filename,
    sizeLabel: feedbackByteLabel(file.sizeBytes),
  };
}

export function feedbackByteLabel(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  const mb = size / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

async function roomFor(q: Query, viewer: FeedbackViewer, itemId: string): Promise<FeedbackRoom> {
  const item = await getItem(q, viewer, cleanId(itemId));
  if (!item.canEdit) throw new FeedbackError(FEEDBACK_FILE_ADD);
  return {
    count: item.files.length,
    bytes: item.files.reduce((sum, file) => sum + file.sizeBytes, 0),
  };
}

/**
 * Store files that already passed the type check. The server scans them
 * before this runs. Another shop's note is refused. Bytes are not returned.
 */
export async function storeFeedbackFiles(
  q: Query,
  viewer: FeedbackViewer,
  itemId: string,
  incoming: FeedbackUpload[],
): Promise<Awaited<ReturnType<typeof getItem>>> {
  const id = cleanId(itemId);
  if (!incoming.length) return getItem(q, viewer, id);
  const room = await roomFor(q, viewer, id);
  const prepared = planFeedbackFiles(room, incoming);
  for (const file of prepared) {
    await q(
      `insert into feedback_files (item_id, shop_id, user_id, filename, content_type, size_bytes, data)
       values ($1::uuid, $2, $3, $4, $5, $6, $7)`,
      [id, viewer.shopId, viewer.userId, file.filename, file.contentType, file.bytes.byteLength, Buffer.from(file.bytes)],
    );
  }
  return getItem(q, viewer, id);
}

export async function removeFeedbackFile(
  q: Query,
  viewer: FeedbackViewer,
  itemId: string,
  fileId: string,
): Promise<Awaited<ReturnType<typeof getItem>>> {
  const item = cleanId(itemId);
  const file = cleanId(fileId);
  const row = await getItem(q, viewer, item);
  if (!row.canDelete) throw new FeedbackError(FEEDBACK_FILE_REMOVE);
  const gone = await q<{ id: string }>(
    `delete from feedback_files f
       using feedback_items i
      where f.id = $1::uuid and f.item_id = i.id and i.id = $2::uuid
        and f.shop_id = $3 and i.shop_id = $3
        and ($4::boolean or (i.user_id = $5 and i.status = 'new'))
      returning f.id::text as id`,
    [file, item, viewer.shopId, viewer.isAdmin, viewer.userId],
  );
  if (!gone[0]) throw new FeedbackError(FEEDBACK_FILE_MISSING);
  return getItem(q, viewer, item);
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (typeof value === "string" && value.startsWith("\\x") && value.length > 2) {
    return new Uint8Array(Buffer.from(value.slice(2), "hex"));
  }
  return null;
}

/** Bytes for one file the caller's shop can already see. Null when it is not theirs. */
export async function openFeedbackFile(
  q: Query,
  viewer: FeedbackViewer,
  fileId: string,
): Promise<{ filename: string; contentType: string; bytes: Uint8Array } | null> {
  const id = cleanId(fileId);
  const rows = await q<{ filename: string; content_type: string; data: unknown }>(
    `select f.filename, f.content_type, f.data
       from feedback_files f
       join feedback_items i on i.id = f.item_id
      where f.id = $1::uuid and f.shop_id = $2 and i.shop_id = $2
      limit 1`,
    [id, viewer.shopId],
  );
  const row = rows[0];
  if (!row) return null;
  const bytes = asBytes(row.data);
  if (!bytes) return null;
  return { filename: row.filename, contentType: row.content_type, bytes };
}
