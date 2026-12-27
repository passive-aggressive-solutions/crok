/**
 * Shop-scoped wiki edits and CROKpoints. The caller sets crok.shop_id.
 * Point rows store ids and counts, never a question or an answer.
 */
import {
  answerKey,
  badgeTier,
  DEFAULT_BADGE_THRESHOLDS,
  estimateAward,
  estimateCreator,
  moduleForScreen,
  wikiAward,
  type BadgeTier,
  type Thresholds,
} from "./merit-core.ts";
import { MODULE_REGISTRY } from "./modules.ts";

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
export type Db = { query: Query };

export type EarnedBadge = { moduleId: string; label: string; tier: BadgeTier; points: number };
export type ThresholdRow = { moduleId: string; label: string; bronze: number; silver: number; gold: number };
export type WikiRevision = {
  id: number;
  body: string;
  editorName: string;
  editorUserId: string;
  createdAt: string;
  undone: boolean;
};

const BODY = 4000;

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

export async function ready(sql: Db, table: string): Promise<boolean> {
  const rows = await sql.query<{ t: string | null }>(`select to_regclass($1)::text as t`, [`public.${table}`]);
  return Boolean(rows[0]?.t);
}

async function editorName(sql: Db, shopId: string, userId: string): Promise<string> {
  const rows = await sql.query<{ name: string }>(
    `select name from employees
      where shop_id = $1 and user_id = $2 and coalesce(btrim(name), '') <> ''
      order by id limit 1`,
    [shopId, userId],
  );
  return rows[0]?.name?.trim() || "Employee";
}

function subject(projectId: number): string {
  return `p:${projectId}`;
}

export async function notePrinted(sql: Db, shopId: string, userId: string, projectId: number): Promise<void> {
  await sql.query(
    `insert into crok_point_event (shop_id, user_id, module_id, kind, subject_key, points)
     values ($1, $2, 'estimate', 'estimate_printed', $3, 0)
     on conflict (shop_id, user_id, kind, subject_key) do nothing`,
    [shopId, userId, subject(projectId)],
  );
}

/** No row until the creator printed and the proposal is accepted for the first time. */
export async function awardAcceptedEstimate(
  query: Query,
  shopId: string,
  userId: string,
  projectId: number,
  local = false,
): Promise<void> {
  const found = await query<{ t: string | null }>(`select to_regclass('public.crok_point_event')::text as t`);
  if (!found[0]?.t) return;
  await query(`select set_config('crok.shop_id', $1, $2), set_config('crok.user_id', $3, $2)`, [shopId, local, userId]);
  const project = await query<{ user_id: string; created_by: string | null }>(
    `select user_id, created_by from projects where id = $1`,
    [projectId],
  );
  if (!project[0]) return;
  const prints = await query<{ user_id: string }>(
    `select user_id from crok_point_event
      where shop_id = $1 and kind = 'estimate_printed' and subject_key = $2 and undone_at is null`,
    [shopId, subject(projectId)],
  );
  const award = estimateAward({
    creatorId: estimateCreator(project[0]),
    printedBy: prints.map((row) => row.user_id),
    fresh: true,
  });
  if (!award) return;
  await query(
    `insert into crok_point_event (shop_id, user_id, module_id, kind, subject_key, points)
     values ($1, $2, 'estimate', 'estimate_accepted', $3, $4)
     on conflict (shop_id, user_id, kind, subject_key) do nothing`,
    [shopId, award.userId, subject(projectId), award.points],
  );
}

export async function revisionsFor(sql: Db, shopId: string, screenId: string, question: string): Promise<WikiRevision[]> {
  const screen = screenId.replace(/[^a-z0-9:-]/gi, "").slice(0, 40);
  return wikiRevisions(sql, shopId, answerKey(screen, question));
}

export async function readStanding(sql: Db, shopId: string, screenId: string, question: string): Promise<string | null> {
  const key = answerKey(screenId, question);
  const rows = await sql.query<{ body: string }>(
    `select body from assistant_wiki where shop_id = $1 and answer_key = $2 and btrim(body) <> '' limit 1`,
    [shopId, key],
  );
  return rows[0]?.body ?? null;
}

async function wikiRevisions(sql: Db, shopId: string, key: string): Promise<WikiRevision[]> {
  const rows = await sql.query<{
    id: number;
    body: string;
    editor_user_id: string;
    editor_name: string;
    created_at: unknown;
    undone_at: unknown;
  }>(
    `select r.id, r.body, r.editor_user_id, r.editor_name, r.created_at, r.undone_at
       from assistant_wiki_revision r
       join assistant_wiki w on w.id = r.wiki_id and w.shop_id = r.shop_id
      where r.shop_id = $1 and w.answer_key = $2
      order by r.id`,
    [shopId, key],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    body: row.body,
    editorName: row.editor_name,
    editorUserId: row.editor_user_id,
    createdAt: iso(row.created_at),
    undone: row.undone_at != null,
  }));
}

export async function saveWiki(
  sql: Db,
  shopId: string,
  userId: string,
  input: { screenId: string; question: string; body: string; base: string },
): Promise<{ body: string; revisions: WikiRevision[] }> {
  const body = input.body.trim();
  const base = input.base.trim();
  if (!body) throw new Error("The answer needs some text.");
  if (body.length > BODY) throw new Error("That answer is too long.");
  const screenId = input.screenId.replace(/[^a-z0-9:-]/gi, "").slice(0, 40);
  const key = answerKey(screenId, input.question);
  const moduleId = moduleForScreen(screenId);
  const title = input.question.trim().replace(/\s+/g, " ").slice(0, 200);
  const current = await sql.query<{ id: number; body: string }>(
    `select id, body from assistant_wiki where shop_id = $1 and answer_key = $2 limit 1`,
    [shopId, key],
  );
  const same = current[0] ? current[0].body === body : body === base;
  if (same) return { body: current[0]?.body ?? base, revisions: await wikiRevisions(sql, shopId, key) };
  const name = await editorName(sql, shopId, userId);
  const saved = await sql.query<{ id: number }>(
    `insert into assistant_wiki (shop_id, answer_key, screen_id, module_id, title, body)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (shop_id, answer_key) do update
       set body = excluded.body, title = excluded.title, screen_id = excluded.screen_id,
           module_id = excluded.module_id, updated_at = now()
     returning id`,
    [shopId, key, screenId, moduleId, title, body],
  );
  const wikiId = Number(saved[0]?.id);
  const rev = await sql.query<{ id: number }>(
    `insert into assistant_wiki_revision (shop_id, wiki_id, body, editor_user_id, editor_name)
     values ($1, $2, $3, $4, $5)
     returning id`,
    [shopId, wikiId, body, userId, name],
  );
  await sql.query(
    `insert into crok_point_event (shop_id, user_id, module_id, kind, subject_key, points)
     values ($1, $2, $3, 'wiki_edit', $4, $5)
     on conflict (shop_id, user_id, kind, subject_key) do nothing`,
    [shopId, userId, moduleId, `w:${Number(rev[0]?.id)}`, wikiAward(true)],
  );
  return { body, revisions: await wikiRevisions(sql, shopId, key) };
}

export async function revertWiki(sql: Db, shopId: string, userId: string, revisionId: number): Promise<{ body: string }> {
  void userId;
  const rev = await sql.query<{ id: number; wiki_id: number }>(
    `update assistant_wiki_revision set undone_at = now()
      where id = $1 and shop_id = $2 and undone_at is null
      returning id, wiki_id`,
    [revisionId, shopId],
  );
  if (!rev[0]) throw new Error("That revision is already reverted.");
  await sql.query(
    `update crok_point_event set undone_at = now()
      where shop_id = $1 and kind = 'wiki_edit' and subject_key = $2 and undone_at is null`,
    [shopId, `w:${revisionId}`],
  );
  const kept = await sql.query<{ body: string }>(
    `select body from assistant_wiki_revision
      where shop_id = $1 and wiki_id = $2 and undone_at is null
      order by id desc limit 1`,
    [shopId, rev[0].wiki_id],
  );
  const body = kept[0]?.body ?? "";
  await sql.query(`update assistant_wiki set body = $2, updated_at = now() where id = $1 and shop_id = $3`, [
    rev[0].wiki_id,
    body,
    shopId,
  ]);
  return { body };
}

export async function thresholds(sql: Db, shopId: string): Promise<Map<string, Thresholds>> {
  const map = new Map<string, Thresholds>();
  if (!(await ready(sql, "badge_threshold"))) return map;
  const rows = await sql.query<{ module_id: string; bronze: number; silver: number; gold: number }>(
    `select module_id, bronze, silver, gold from badge_threshold where shop_id = $1`,
    [shopId],
  );
  for (const row of rows) {
    map.set(row.module_id, { bronze: Number(row.bronze), silver: Number(row.silver), gold: Number(row.gold) });
  }
  return map;
}

export async function earned(sql: Db, shopId: string): Promise<Map<string, EarnedBadge[]>> {
  const byUser = new Map<string, EarnedBadge[]>();
  if (!(await ready(sql, "crok_point_event"))) return byUser;
  const limits = await thresholds(sql, shopId);
  const rows = await sql.query<{ user_id: string; module_id: string; points: number }>(
    `select user_id, module_id, coalesce(sum(points), 0)::int as points
       from crok_point_event
      where shop_id = $1 and undone_at is null and points > 0
      group by user_id, module_id`,
    [shopId],
  );
  for (const row of rows) {
    const mod = MODULE_REGISTRY.find((item) => item.id === row.module_id);
    const tier = badgeTier(Number(row.points), limits.get(row.module_id) ?? DEFAULT_BADGE_THRESHOLDS);
    if (tier === "none" || !mod) continue;
    const list = byUser.get(row.user_id) ?? [];
    list.push({ moduleId: row.module_id, label: mod.label, tier, points: Number(row.points) });
    byUser.set(row.user_id, list);
  }
  return byUser;
}
