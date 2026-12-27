/**
 * Feedback board core: bug reports and feature ideas from everyone in a shop,
 * with +1 votes. Pure rules plus the SQL store, written against a minimal
 * query function and with no imports, so the server functions
 * (src/lib/feedback.ts) and the node tests (PGLite) share one implementation.
 *
 * Every store call takes the caller's FeedbackViewer (user, shop, admin flag,
 * resolved server-side from the session) and filters by its shop_id.
 */

export const FEEDBACK_KINDS = ["bug", "feature"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_STATUSES = ["new", "planned", "in_progress", "done", "wont_do", "duplicate"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/** Statuses that still count as open work (ranked in Top bugs / Top ideas). */
export const OPEN_STATUSES: readonly FeedbackStatus[] = ["new", "planned", "in_progress"];

export const STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: "New",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  wont_do: "Won't do",
  duplicate: "Duplicate",
};
export const KIND_LABEL: Record<FeedbackKind, string> = { bug: "Bug", feature: "Idea" };

export const BODY_MAX = 1000;
export const NOTE_MAX = 1000;
/** Submissions per user per rolling 24 hours. */
export const DAILY_LIMIT = 20;
/** Newest items loaded for a board. */
export const BOARD_LIMIT = 500;

export type FeedbackViewer = { userId: string; shopId: string; isAdmin: boolean; name: string };

/** A file kept with the note. The board gets this. The bytes stay on the file route. */
export type FeedbackFileMeta = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type FeedbackItem = {
  id: string;
  kind: FeedbackKind;
  body: string;
  status: FeedbackStatus;
  duplicateOf: string | null;
  adminNote: string;
  authorName: string;
  mine: boolean;
  votes: number;
  myVote: boolean;
  createdMs: number;
  updatedMs: number;
  canEdit: boolean;
  canDelete: boolean;
  files: FeedbackFileMeta[];
};

export class FeedbackError extends Error {}

/** Owner or developer (role or flag), or admin access to Reports. The admin role name is not enough. */
export function isFeedbackAdmin(me: {
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  access: Record<string, string>;
}): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = (me.role || "").trim().toLowerCase();
  if (role === "owner" || role === "developer") return true;
  return me.access.report === "admin";
}

/** Authors may edit their own item while it is still 'new'. */
export function canEditItem(viewer: Pick<FeedbackViewer, "userId">, item: { userId: string; status: FeedbackStatus }) {
  return item.userId === viewer.userId && item.status === "new";
}

/** Authors may delete their own 'new' item; admins may delete any (spam). */
export function canDeleteItem(viewer: Pick<FeedbackViewer, "userId" | "isAdmin">, item: { userId: string; status: FeedbackStatus }) {
  return viewer.isAdmin || canEditItem(viewer, item);
}

export function isKind(v: unknown): v is FeedbackKind {
  return typeof v === "string" && (FEEDBACK_KINDS as readonly string[]).includes(v);
}
export function isStatus(v: unknown): v is FeedbackStatus {
  return typeof v === "string" && (FEEDBACK_STATUSES as readonly string[]).includes(v);
}

/** Plain text only: trims, drops control characters (keeps newlines and tabs), enforces the limit. */
export function cleanText(v: unknown, max: number, what: string, allowEmpty = false): string {
  if (typeof v !== "string") throw new FeedbackError(`${what} must be text.`);
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (!t && !allowEmpty) throw new FeedbackError(`${what} is empty.`);
  if (t.length > max) throw new FeedbackError(`${what} is over ${max} characters.`);
  return t;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function cleanId(v: unknown): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new FeedbackError("Unknown item.");
  return v.toLowerCase();
}

/** First line, shortened: what lists and the widget show as a title. */
export function feedbackTitle(body: string, max = 80): string {
  const line = body.split("\n").find((l) => l.trim()) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const byVotes = (a: FeedbackItem, b: FeedbackItem) => b.votes - a.votes || b.createdMs - a.createdMs;

export function topOpen(items: FeedbackItem[], kind: FeedbackKind, n = Infinity): FeedbackItem[] {
  return items.filter((i) => i.kind === kind && OPEN_STATUSES.includes(i.status)).sort(byVotes).slice(0, n);
}

export type FeedbackSummary = {
  topIdeas: FeedbackItem[];
  topBugs: FeedbackItem[];
  counts: Record<FeedbackStatus, number>;
  newThisWeek: number;
  top: FeedbackItem | null;
};

export function summarize(items: FeedbackItem[], nowMs = Date.now()): FeedbackSummary {
  const counts = Object.fromEntries(FEEDBACK_STATUSES.map((s) => [s, 0])) as Record<FeedbackStatus, number>;
  for (const i of items) counts[i.status] += 1;
  const week = nowMs - 7 * 24 * 3600 * 1000;
  const open = items.filter((i) => OPEN_STATUSES.includes(i.status)).sort(byVotes);
  return {
    topIdeas: topOpen(items, "feature", 5),
    topBugs: topOpen(items, "bug", 5),
    counts,
    newThisWeek: items.filter((i) => i.createdMs >= week && i.status !== "duplicate").length,
    top: open[0] ?? null,
  };
}

/* ------------------------------------------------------------------ store */

/** Minimal query function: parameterized SQL in, rows out. */
export type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

type Row = {
  id: string;
  kind: FeedbackKind;
  body: string;
  status: FeedbackStatus;
  duplicate_of: string | null;
  admin_note: string;
  author_name: string;
  user_id: string;
  created_ms: number | string;
  updated_ms: number | string;
  votes: number | string;
  my_vote: boolean;
  files: unknown;
};

const ITEM_SELECT = `
  select i.id::text as id, i.kind, i.body, i.status, i.duplicate_of::text as duplicate_of,
         i.admin_note, i.author_name, i.user_id,
         (extract(epoch from i.created_at) * 1000)::float8 as created_ms,
         (extract(epoch from i.updated_at) * 1000)::float8 as updated_ms,
         (select count(*) from feedback_votes v where v.item_id = i.id)::int as votes,
         exists (select 1 from feedback_votes v where v.item_id = i.id and v.user_id = $2) as my_vote,
         coalesce((
           select json_agg(json_build_object(
                    'id', f.id::text,
                    'filename', f.filename,
                    'contentType', f.content_type,
                    'sizeBytes', f.size_bytes
                  ) order by f.created_at, f.id)
             from feedback_files f
            where f.item_id = i.id and f.shop_id = i.shop_id
         ), '[]'::json) as files
    from feedback_items i`;

function asFiles(raw: unknown): FeedbackFileMeta[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out: FeedbackFileMeta[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : "";
    const filename = typeof rec.filename === "string" ? rec.filename : "";
    const contentType = typeof rec.contentType === "string" ? rec.contentType : "";
    const sizeBytes = Number(rec.sizeBytes);
    if (!id || !filename || !contentType || !Number.isFinite(sizeBytes)) continue;
    out.push({ id, filename, contentType, sizeBytes });
  }
  return out;
}

function toItem(viewer: FeedbackViewer, r: Row): FeedbackItem {
  const item = { userId: r.user_id, status: r.status };
  return {
    id: r.id,
    kind: r.kind,
    body: r.body,
    status: r.status,
    duplicateOf: r.duplicate_of,
    adminNote: r.admin_note,
    authorName: r.author_name || "Someone",
    mine: r.user_id === viewer.userId,
    votes: Number(r.votes),
    myVote: !!r.my_vote,
    createdMs: Number(r.created_ms),
    updatedMs: Number(r.updated_ms),
    canEdit: canEditItem(viewer, item),
    canDelete: canDeleteItem(viewer, item),
    files: asFiles(r.files),
  };
}

/** Everything on the shop's board, newest first (capped at BOARD_LIMIT). */
export async function listItems(q: Query, viewer: FeedbackViewer): Promise<FeedbackItem[]> {
  const rows = await q<Row>(
    `${ITEM_SELECT} where i.shop_id = $1 order by i.created_at desc limit ${BOARD_LIMIT}`,
    [viewer.shopId, viewer.userId],
  );
  return rows.map((r) => toItem(viewer, r));
}

async function getRow(q: Query, viewer: FeedbackViewer, id: string): Promise<Row> {
  const rows = await q<Row>(`${ITEM_SELECT} where i.shop_id = $1 and i.id = $3::uuid limit 1`, [
    viewer.shopId,
    viewer.userId,
    id,
  ]);
  if (!rows[0]) throw new FeedbackError("That item is not on your shop's board.");
  return rows[0];
}

export async function getItem(q: Query, viewer: FeedbackViewer, id: string): Promise<FeedbackItem> {
  return toItem(viewer, await getRow(q, viewer, cleanId(id)));
}

export async function submitItem(
  q: Query,
  viewer: FeedbackViewer,
  input: { kind: unknown; body: unknown },
): Promise<FeedbackItem> {
  if (!isKind(input.kind)) throw new FeedbackError("Pick Bug or Idea.");
  const body = cleanText(input.body, BODY_MAX, "Your note");
  const recent = await q<{ n: number | string }>(
    `select count(*)::int as n from feedback_items where user_id = $1 and created_at > now() - interval '1 day'`,
    [viewer.userId],
  );
  if (Number(recent[0]?.n ?? 0) >= DAILY_LIMIT) {
    throw new FeedbackError(`That's ${DAILY_LIMIT} notes in a day. Try again tomorrow.`);
  }
  const made = await q<{ id: string }>(
    `with ins as (
       insert into feedback_items (shop_id, user_id, author_name, kind, body)
       values ($1, $2, $3, $4, $5) returning id
     ), vote as (
       insert into feedback_votes (item_id, user_id) select id, $2 from ins
     )
     select id::text as id from ins`,
    [viewer.shopId, viewer.userId, viewer.name.slice(0, 120), input.kind, body],
  );
  return getItem(q, viewer, made[0].id);
}

export async function editItem(
  q: Query,
  viewer: FeedbackViewer,
  input: { id: unknown; kind?: unknown; body: unknown },
): Promise<FeedbackItem> {
  const id = cleanId(input.id);
  const row = await getRow(q, viewer, id);
  if (!canEditItem(viewer, { userId: row.user_id, status: row.status })) {
    throw new FeedbackError("Only the author can edit, and only while it is New.");
  }
  const body = cleanText(input.body, BODY_MAX, "Your note");
  const kind = input.kind === undefined ? row.kind : input.kind;
  if (!isKind(kind)) throw new FeedbackError("Pick Bug or Idea.");
  await q(
    `update feedback_items set body = $3, kind = $4, updated_at = now()
      where shop_id = $1 and id = $2::uuid and user_id = $5 and status = 'new'`,
    [viewer.shopId, id, body, kind, viewer.userId],
  );
  return getItem(q, viewer, id);
}

export async function deleteItem(q: Query, viewer: FeedbackViewer, input: { id: unknown }): Promise<{ id: string }> {
  const id = cleanId(input.id);
  const row = await getRow(q, viewer, id);
  if (!canDeleteItem(viewer, { userId: row.user_id, status: row.status })) {
    throw new FeedbackError("Only the author can delete, and only while it is New.");
  }
  await q(`delete from feedback_items where shop_id = $1 and id = $2::uuid`, [viewer.shopId, id]);
  return { id };
}

/** Sets this user's +1 on an item (idempotent). Duplicates can't be voted on. */
export async function setVote(
  q: Query,
  viewer: FeedbackViewer,
  input: { id: unknown; on: unknown },
): Promise<FeedbackItem> {
  const id = cleanId(input.id);
  const row = await getRow(q, viewer, id);
  if (input.on === true) {
    if (row.status === "duplicate") throw new FeedbackError("Vote on the item this was merged into.");
    await q(`insert into feedback_votes (item_id, user_id) values ($1::uuid, $2) on conflict do nothing`, [
      id,
      viewer.userId,
    ]);
  } else {
    await q(`delete from feedback_votes where item_id = $1::uuid and user_id = $2`, [id, viewer.userId]);
  }
  return getItem(q, viewer, id);
}

/**
 * Admins: status, admin note, duplicates. Marking a duplicate copies its votes
 * (and anything already merged into it) onto the target, in one statement.
 */
export async function setStatus(
  q: Query,
  viewer: FeedbackViewer,
  input: { id: unknown; status: unknown; adminNote?: unknown; duplicateOf?: unknown },
): Promise<FeedbackItem> {
  if (!viewer.isAdmin) throw new FeedbackError("Only owners and admins can change status.");
  const id = cleanId(input.id);
  if (!isStatus(input.status)) throw new FeedbackError("Unknown status.");
  const row = await getRow(q, viewer, id);
  const note = input.adminNote === undefined ? row.admin_note : cleanText(input.adminNote, NOTE_MAX, "Admin note", true);
  if (input.status !== "duplicate") {
    await q(
      `update feedback_items
          set status = $3, admin_note = $4, duplicate_of = null, updated_at = now(),
              status_at = case when status = $3 then status_at else now() end
        where shop_id = $1 and id = $2::uuid`,
      [viewer.shopId, id, input.status, note],
    );
    return getItem(q, viewer, id);
  }
  const target = cleanId(input.duplicateOf);
  if (target === id) throw new FeedbackError("An item can't duplicate itself.");
  const t = await getRow(q, viewer, target);
  if (t.status === "duplicate") throw new FeedbackError("Pick the original item, not another duplicate.");
  await q(
    `with moved as (
       insert into feedback_votes (item_id, user_id, created_at)
       select $3::uuid, v.user_id, v.created_at
         from feedback_votes v join feedback_items i on i.id = v.item_id
        where i.shop_id = $1 and (i.id = $2::uuid or i.duplicate_of = $2::uuid)
       on conflict do nothing
       returning 1
     ), repoint as (
       update feedback_items set duplicate_of = $3::uuid, updated_at = now()
        where shop_id = $1 and duplicate_of = $2::uuid
       returning 1
     )
     update feedback_items
        set status = 'duplicate', duplicate_of = $3::uuid, admin_note = $4, updated_at = now(), status_at = now()
      where shop_id = $1 and id = $2::uuid`,
    [viewer.shopId, id, target, note],
  );
  return getItem(q, viewer, id);
}
