import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { canLockAssemblies, assertCanLock } from "@/lib/access";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { noteChange } from "@/lib/changelog";
import { deleteUnlockedIndustry, STANDARD_SCORE_SEED } from "@/lib/scorecards-core";

export type IndustryType = {
  id: number;
  name: string;
  locked: boolean;
  sortOrder: number;
  cards: number;
};

export type ScoreCard = {
  id: number;
  industryId: number;
  industryName: string;
  name: string;
  description: string;
  locked: boolean;
  sortOrder: number;
  lines: ScoreLine[];
};

export type ScoreLine = {
  id: number;
  name: string;
  weight: number;
  sortOrder: number;
  notes: string;
};

export type BidReview = {
  id: number;
  projectId: number | null;
  jobNumber: string;
  jobName: string;
  title: string;
  client: string;
  cardId: number;
  cardName: string;
  industryName: string;
  overall: number;
  status: string;
  notes: string;
  matched: string[];
  gaps: string[];
  scores: { lineId: number; name: string; weight: number; score: number; notes: string }[];
};

let ready = false;

async function ensureScorecards(userId: string) {
  const sql = await getSql();
  if (!ready) {
    await requireTables(
      (text, params) => sql.query(text, params),
      ["industry_types", "score_cards", "score_card_lines", "bid_reviews", "bid_review_scores"],
      "Scorecards",
    );
    ready = true;
  }
  const n = await sql.query<{ n: number }>(
    `select count(*)::int as n from industry_types where user_id = $1`,
    [userId],
  );
  if (Number(n[0]?.n) > 0) return;
  let sort = 0;
  for (const seed of STANDARD_SCORE_SEED) {
    sort += 1;
    const ind = await sql.query<{ id: number }>(
      `insert into industry_types (user_id, name, locked, sort_order)
       values ($1, $2, true, $3) returning id`,
      [userId, seed.industry, sort],
    );
    const industryId = ind[0]?.id;
    if (!industryId) continue;
    const card = await sql.query<{ id: number }>(
      `insert into score_cards (user_id, industry_id, name, description, locked, sort_order)
       values ($1, $2, $3, $4, true, 1) returning id`,
      [userId, industryId, seed.card, seed.blurb],
    );
    const cardId = card[0]?.id;
    if (!cardId) continue;
    let lineSort = 0;
    for (const [name, weight] of seed.lines) {
      lineSort += 1;
      await sql.query(
        `insert into score_card_lines (user_id, card_id, name, weight, sort_order)
         values ($1, $2, $3, $4, $5)`,
        [userId, cardId, name, weight, lineSort],
      );
    }
  }
}

export function canLockScorecards(role: string, access: Record<string, string>) {
  return canLockAssemblies(role, access as never) || access.estimate === "edit" || access.estimate === "admin";
}

export const listIndustries = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<IndustryType[]> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{
      id: number;
      name: string;
      locked: boolean;
      sort_order: number;
      cards: number;
    }>(
      `select i.id, i.name, i.locked, i.sort_order,
              (select count(*)::int from score_cards c where c.industry_id = i.id) as cards
       from industry_types i
       where i.user_id = $1
       order by i.sort_order, i.name`,
      [context.userId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      locked: Boolean(r.locked),
      sortOrder: r.sort_order,
      cards: r.cards,
    }));
  });

export const upsertIndustry = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.number().optional(), name: z.string().min(1).max(80) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const name = data.name.trim();
    if (data.id) {
      const row = await sql.query<{ locked: boolean }>(
        `select locked from industry_types where id = $1 and user_id = $2`,
        [data.id, context.userId],
      );
      if (!row[0]) throw new Error("Industry not found");
      if (row[0].locked) throw new Error("Unlock this industry first");
      await sql.query(`update industry_types set name = $1 where id = $2 and user_id = $3`, [
        name,
        data.id,
        context.userId,
      ]);
    } else {
      const max = await sql.query<{ n: number }>(
        `select coalesce(max(sort_order),0)::int as n from industry_types where user_id = $1`,
        [context.userId],
      );
      await sql.query(
        `insert into industry_types (user_id, name, locked, sort_order) values ($1, $2, false, $3)`,
        [context.userId, name, (max[0]?.n ?? 0) + 1],
      );
    }
    return listIndustries({ data: undefined });
  });

export const setIndustryLock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number(), locked: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanLock(context.userId);
    await ensureScorecards(context.userId);
    const sql = await getSql();
    await sql.query(`update industry_types set locked = $1 where id = $2 and user_id = $3`, [
      data.locked,
      data.id,
      context.userId,
    ]);
    return listIndustries({ data: undefined });
  });

export const deleteIndustry = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    await deleteUnlockedIndustry(
      (text, params) => sql.query(text, params),
      context.userId,
      data.id,
    );
    return listIndustries({ data: undefined });
  });

export const listScoreCards = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ industryId: z.number().optional() }).parse(input ?? {}))
  .handler(async ({ context, data }): Promise<ScoreCard[]> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const cards = await sql.query<{
      id: number;
      industry_id: number;
      industry_name: string;
      name: string;
      description: string;
      locked: boolean;
      sort_order: number;
    }>(
      `select c.id, c.industry_id, i.name as industry_name, c.name, c.description, c.locked, c.sort_order
       from score_cards c
       join industry_types i on i.id = c.industry_id
       where c.user_id = $1 and ($2::int is null or c.industry_id = $2)
       order by i.sort_order, c.sort_order, c.name`,
      [context.userId, data.industryId ?? null],
    );
    const lines = await sql.query<{
      id: number;
      card_id: number;
      name: string;
      weight: number;
      sort_order: number;
      notes: string;
    }>(
      `select id, card_id, name, weight, sort_order, notes from score_card_lines
       where user_id = $1 order by sort_order, id`,
      [context.userId],
    );
    const byCard = new Map<number, ScoreLine[]>();
    for (const l of lines) {
      const arr = byCard.get(l.card_id) ?? [];
      arr.push({
        id: l.id,
        name: l.name,
        weight: l.weight,
        sortOrder: l.sort_order,
        notes: l.notes,
      });
      byCard.set(l.card_id, arr);
    }
    return cards.map((c) => ({
      id: c.id,
      industryId: c.industry_id,
      industryName: c.industry_name,
      name: c.name,
      description: c.description,
      locked: Boolean(c.locked),
      sortOrder: c.sort_order,
      lines: byCard.get(c.id) ?? [],
    }));
  });

export const upsertScoreCard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().optional(),
        industryId: z.number(),
        name: z.string().min(1).max(120),
        description: z.string().optional(),
        lines: z
          .array(z.object({ id: z.number().optional(), name: z.string().min(1), weight: z.number(), notes: z.string().optional() }))
          .optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const ind = await sql.query<{ id: number }>(
      `select id from industry_types where id = $1 and user_id = $2`,
      [data.industryId, context.userId],
    );
    if (!ind[0]) throw new Error("Industry not found");
    let cardId = data.id;
    if (cardId) {
      const row = await sql.query<{ locked: boolean }>(
        `select locked from score_cards where id = $1 and user_id = $2`,
        [cardId, context.userId],
      );
      if (!row[0]) throw new Error("Score card not found");
      if (row[0].locked) throw new Error("Unlock this score card first");
      await sql.query(
        `update score_cards set name = $1, description = $2, industry_id = $3 where id = $4 and user_id = $5`,
        [data.name.trim(), data.description ?? "", data.industryId, cardId, context.userId],
      );
    } else {
      const ins = await sql.query<{ id: number }>(
        `insert into score_cards (user_id, industry_id, name, description, locked, sort_order)
         values ($1, $2, $3, $4, false, 99) returning id`,
        [context.userId, data.industryId, data.name.trim(), data.description ?? ""],
      );
      cardId = ins[0]?.id;
    }
    if (!cardId) throw new Error("Could not save score card");
    if (data.lines) {
      await sql.query(`delete from score_card_lines where card_id = $1 and user_id = $2`, [cardId, context.userId]);
      let sort = 0;
      for (const line of data.lines) {
        sort += 1;
        await sql.query(
          `insert into score_card_lines (user_id, card_id, name, weight, sort_order, notes)
           values ($1, $2, $3, $4, $5, $6)`,
          [context.userId, cardId, line.name.trim(), Math.max(0, Math.round(line.weight) || 0), sort, line.notes ?? ""],
        );
      }
    }
    await noteChange(context.userId, "score", `{who} saved score card ${data.name.trim()}.`);
    return listScoreCards({ data: { industryId: data.industryId } });
  });

export const setScoreCardLock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number(), locked: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanLock(context.userId);
    await ensureScorecards(context.userId);
    const sql = await getSql();
    await sql.query(`update score_cards set locked = $1 where id = $2 and user_id = $3`, [
      data.locked,
      data.id,
      context.userId,
    ]);
    const row = await sql.query<{ industry_id: number }>(
      `select industry_id from score_cards where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    return listScoreCards({ data: { industryId: row[0]?.industry_id } });
  });

export const deleteScoreCard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const row = await sql.query<{ locked: boolean; industry_id: number }>(
      `select locked, industry_id from score_cards where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    if (!row[0]) throw new Error("Score card not found");
    if (row[0].locked) throw new Error("Unlock this score card first");
    await sql.query(`delete from score_cards where id = $1 and user_id = $2`, [data.id, context.userId]);
    return listScoreCards({ data: { industryId: row[0].industry_id } });
  });

export const startBidReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), cardId: z.number(), documentId: z.number().optional() }).parse(input),
  )
  .handler(async ({ context, data }): Promise<BidReview> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const job = await sql.query<{ id: number; number: string; name: string }>(
      `select id, number, name from projects where user_id = $1 and number = $2 limit 1`,
      [context.userId, data.ref],
    );
    if (!job[0]) throw new Error("Estimate not found");
    const card = await sql.query<{ id: number; name: string; industry_name: string }>(
      `select c.id, c.name, i.name as industry_name
       from score_cards c join industry_types i on i.id = c.industry_id
       where c.id = $1 and c.user_id = $2`,
      [data.cardId, context.userId],
    );
    if (!card[0]) throw new Error("Score card not found");
    const ins = await sql.query<{ id: number }>(
      `insert into bid_reviews (user_id, project_id, card_id, document_id, overall, status)
       values ($1, $2, $3, $4, 0, 'draft') returning id`,
      [context.userId, job[0].id, data.cardId, data.documentId ?? null],
    );
    const reviewId = ins[0]?.id;
    if (!reviewId) throw new Error("Could not open score card");
    const lines = await sql.query<{ id: number; name: string; weight: number }>(
      `select id, name, weight from score_card_lines where card_id = $1 order by sort_order`,
      [data.cardId],
    );
    for (const line of lines) {
      await sql.query(
        `insert into bid_review_scores (user_id, review_id, line_id, score) values ($1, $2, $3, 0)`,
        [context.userId, reviewId, line.id],
      );
    }
    return loadReview(context.userId, reviewId);
  });

export const openPacketScore = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ documentId: z.number() }).parse(input))
  .handler(async ({ context, data }): Promise<BidReview> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const existing = await sql.query<{ id: number }>(
      `select id from bid_reviews where user_id = $1 and document_id = $2 order by id desc limit 1`,
      [context.userId, data.documentId],
    );
    if (existing[0]) return loadReview(context.userId, existing[0].id);
    const doc = await sql.query<{
      id: number;
      filename: string;
      facts: string;
      score_card_id: number | null;
      project_id: number | null;
    }>(
      `select id, filename, facts, score_card_id, project_id
       from documents where id = $1 and user_id = $2 and kind = 'bid'`,
      [data.documentId, context.userId],
    );
    if (!doc[0]) throw new Error("Bid packet not found");
    if (!doc[0].score_card_id) throw new Error("This packet has no score card");
    let facts: { bidName?: string; client?: string } = {};
    try {
      facts = JSON.parse(doc[0].facts || "{}") as { bidName?: string; client?: string };
    } catch {
      facts = {};
    }
    const title = (facts.bidName || doc[0].filename).slice(0, 120);
    const client = (facts.client || "").slice(0, 120);
    const ins = await sql.query<{ id: number }>(
      `insert into bid_reviews (user_id, project_id, card_id, document_id, overall, status, title, client)
       values ($1, $2, $3, $4, 0, 'draft', $5, $6) returning id`,
      [context.userId, doc[0].project_id, doc[0].score_card_id, doc[0].id, title, client],
    );
    const reviewId = ins[0]?.id;
    if (!reviewId) throw new Error("Could not open the score card");
    const lines = await sql.query<{ id: number }>(
      `select id from score_card_lines where card_id = $1 order by sort_order`,
      [doc[0].score_card_id],
    );
    for (const line of lines) {
      await sql.query(
        `insert into bid_review_scores (user_id, review_id, line_id, score) values ($1, $2, $3, 0)`,
        [context.userId, reviewId, line.id],
      );
    }
    return loadReview(context.userId, reviewId);
  });

export const decideBid = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number(),
        decision: z.enum(["estimate", "pass"]),
        ref: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }): Promise<BidReview> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const review = await sql.query<{ id: number; document_id: number | null; status: string }>(
      `select id, document_id, status from bid_reviews where id = $1 and user_id = $2`,
      [data.id, context.userId],
    );
    if (!review[0]) throw new Error("Score card review not found");
    if (review[0].status === "estimated" || review[0].status === "passed") {
      return loadReview(context.userId, data.id);
    }
    if (data.decision === "pass") {
      await sql.query(`update bid_reviews set status = 'passed' where id = $1 and user_id = $2`, [
        data.id,
        context.userId,
      ]);
      await noteChange(context.userId, "bid", `{who} passed on a scored bid.`);
      return loadReview(context.userId, data.id);
    }
    const ref = (data.ref || "").trim();
    if (!ref) throw new Error("The estimate number is missing");
    const job = await sql.query<{ id: number }>(
      `select id from projects where user_id = $1 and number = $2 limit 1`,
      [context.userId, ref],
    );
    if (!job[0]) throw new Error("Estimate not found");
    await sql.query(
      `update bid_reviews set project_id = $1, status = 'estimated' where id = $2 and user_id = $3`,
      [job[0].id, data.id, context.userId],
    );
    if (review[0].document_id) {
      await sql.query(`update documents set project_id = $1 where id = $2 and user_id = $3`, [
        job[0].id,
        review[0].document_id,
        context.userId,
      ]);
    }
    await noteChange(context.userId, "bid", `{who} turned a scored bid into estimate ${ref}.`);
    return loadReview(context.userId, data.id);
  });

export const saveBidReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number(),
        notes: z.string().optional(),
        scores: z.array(z.object({ lineId: z.number(), score: z.number(), notes: z.string().optional() })),
      })
      .parse(input),
  )
  .handler(async ({ context, data }): Promise<BidReview> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    for (const s of data.scores) {
      const score = Math.min(10, Math.max(0, Number(s.score) || 0));
      await sql.query(
        `update bid_review_scores set score = $1, notes = $2
         where review_id = $3 and line_id = $4 and user_id = $5`,
        [score, s.notes ?? "", data.id, s.lineId, context.userId],
      );
    }
    const weights = await sql.query<{ line_id: number; weight: number; score: number }>(
      `select s.line_id, l.weight, s.score
       from bid_review_scores s
       join score_card_lines l on l.id = s.line_id
       where s.review_id = $1 and s.user_id = $2`,
      [data.id, context.userId],
    );
    const wsum = weights.reduce((a, r) => a + r.weight, 0) || 1;
    const overall = weights.reduce((a, r) => a + r.score * r.weight, 0) / wsum;
    await sql.query(
      `update bid_reviews set overall = $1, notes = coalesce($2, notes), status = 'scored'
       where id = $3 and user_id = $4`,
      [overall, data.notes, data.id, context.userId],
    );
    await noteChange(context.userId, "bid", `{who} saved bid scores.`);
    return loadReview(context.userId, data.id);
  });

export const listBidReviews = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string().optional() }).parse(input ?? {}))
  .handler(async ({ context, data }): Promise<BidReview[]> => {
    await ensureScorecards(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ id: number }>(
      `select r.id from bid_reviews r
       join projects p on p.id = r.project_id
       where r.user_id = $1 and ($2::text is null or p.number = $2)
       order by r.id desc
       limit 50`,
      [context.userId, data.ref ?? null],
    );
    const out: BidReview[] = [];
    for (const r of rows) out.push(await loadReview(context.userId, r.id));
    return out;
  });

async function loadReview(userId: string, id: number): Promise<BidReview> {
  const sql = await getSql();
  const rows = await sql.query<{
    id: number;
    project_id: number;
    job_number: string | null;
    job_name: string | null;
    title: string;
    client: string;
    card_id: number;
    card_name: string;
    industry_name: string;
    overall: number;
    status: string;
    notes: string;
    doc_facts: string | null;
  }>(
    `select r.id, r.project_id, p.number as job_number, p.name as job_name,
            r.title, r.client,
            r.card_id, c.name as card_name, i.name as industry_name,
            r.overall, r.status, r.notes, d.facts as doc_facts
     from bid_reviews r
     left join projects p on p.id = r.project_id
     left join documents d on d.id = r.document_id
     join score_cards c on c.id = r.card_id
     join industry_types i on i.id = c.industry_id
     where r.id = $1 and r.user_id = $2`,
    [id, userId],
  );
  const r = rows[0];
  if (!r) throw new Error("Score card review not found");
  let matched: string[] = [];
  let gaps: string[] = [];
  try {
    const facts = JSON.parse(r.doc_facts || "{}") as { matched?: unknown; gaps?: unknown };
    const list = (rows: unknown) =>
      (Array.isArray(rows) ? rows : []).map((row) => String(row).trim()).filter(Boolean).slice(0, 12);
    matched = list(facts.matched);
    gaps = list(facts.gaps);
  } catch {
    matched = [];
    gaps = [];
  }
  const scores = await sql.query<{
    line_id: number;
    name: string;
    weight: number;
    score: number;
    notes: string;
  }>(
    `select s.line_id, l.name, l.weight, s.score, s.notes
     from bid_review_scores s
     join score_card_lines l on l.id = s.line_id
     where s.review_id = $1
     order by l.sort_order`,
    [id],
  );
  return {
    id: r.id,
    projectId: r.project_id == null ? null : Number(r.project_id),
    jobNumber: r.job_number || "",
    jobName: r.job_name || r.title || "",
    title: r.title || r.job_name || "",
    client: r.client || "",
    cardId: r.card_id,
    cardName: r.card_name,
    industryName: r.industry_name,
    overall: Number(r.overall) || 0,
    status: r.status,
    notes: r.notes,
    matched,
    gaps,
    scores: scores.map((s) => ({
      lineId: s.line_id,
      name: s.name,
      weight: s.weight,
      score: Number(s.score) || 0,
      notes: s.notes,
    })),
  };
}
