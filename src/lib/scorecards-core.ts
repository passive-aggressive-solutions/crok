/**
 * Score-card seed and industry delete. The seed runs only when a shop's user
 * has no industries yet. Job cost codes and the public demo list are separate.
 */

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type ScoreSeed = {
  industry: string;
  card: string;
  blurb: string;
  lines: readonly (readonly [string, number])[];
};

/** Industries created for a user who has none. Existing shops are not rewritten. */
export const STANDARD_SCORE_SEED: readonly ScoreSeed[] = [
  {
    industry: "Industrial Controls",
    card: "Controls bid score",
    blurb: "PLC / HMI / network package against drawings and spec.",
    lines: [
      ["Drawing completeness", 15],
      ["Spec / I/O alignment", 20],
      ["Panel & network takeoff", 15],
      ["Labor hours confidence", 15],
      ["Risk / exclusions", 15],
      ["Schedule realism", 10],
      ["Margin vs market", 10],
    ],
  },
  {
    industry: "Electrical",
    card: "Electrical bid score",
    blurb: "Gear, feeder, and device takeoff against the electrical set.",
    lines: [
      ["One-line & panel schedules", 20],
      ["Spec alignment", 15],
      ["Material takeoff coverage", 20],
      ["Labor hours confidence", 15],
      ["Risk / allowances", 10],
      ["Schedule realism", 10],
      ["Margin vs market", 10],
    ],
  },
  {
    industry: "Water / Waste Water",
    card: "Water / waste water bid score",
    blurb: "Process, SCADA, and instrumentation against the water and waste water set.",
    lines: [
      ["Process / P&ID match", 15],
      ["SCADA / telemetry scope", 15],
      ["Instrumentation takeoff", 15],
      ["Spec alignment", 10],
      ["Labor hours confidence", 15],
      ["Risk / exclusions (permits, confined space)", 15],
      ["Schedule realism", 10],
      ["Margin vs market", 5],
    ],
  },
];

export const INDUSTRY_HAS_REVIEWS =
  "This industry has bid reviews. Those scores stay, so it cannot be deleted.";

function fkViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23503";
}

/**
 * Delete an unlocked industry and its cards. A past bid review blocks the
 * delete so the score card it points at is still there to read.
 */
export async function deleteUnlockedIndustry(q: Query, userId: string, id: number): Promise<void> {
  const row = await q<{ locked: boolean }>(
    `select locked from industry_types where id = $1 and user_id = $2`,
    [id, userId],
  );
  if (!row[0]) throw new Error("Industry not found");
  if (row[0].locked) throw new Error("Unlock this industry first");
  const reviews = await q<{ n: number }>(
    `select count(*)::int as n
       from bid_reviews r
       join score_cards c on c.id = r.card_id
      where c.industry_id = $1`,
    [id],
  );
  if (Number(reviews[0]?.n) > 0) throw new Error(INDUSTRY_HAS_REVIEWS);
  try {
    const gone = await q<{ id: number }>(
      `delete from industry_types where id = $1 and user_id = $2 returning id`,
      [id, userId],
    );
    if (!gone[0]) throw new Error("Industry not found");
  } catch (err) {
    if (fkViolation(err)) throw new Error(INDUSTRY_HAS_REVIEWS);
    throw err;
  }
}

/** The card and its industry belong to a user of this shop, and they match. */
export async function requireShopScoreCard(
  q: Query,
  opts: { userIds: readonly string[]; scoreCardId: number; industryId: number },
): Promise<{ industryId: number; cardName: string; industryName: string }> {
  const rows = await q<{
    id: number;
    user_id: string;
    industry_id: number;
    industry_user: string;
    card_name: string;
    industry_name: string;
  }>(
    `select c.id, c.user_id, c.industry_id, i.user_id as industry_user,
            c.name as card_name, i.name as industry_name
       from score_cards c
       join industry_types i on i.id = c.industry_id
      where c.id = $1`,
    [opts.scoreCardId],
  );
  const card = rows[0];
  if (!card) throw new Error("Score card not found");
  const allowed = new Set(opts.userIds.map((id) => id.trim()).filter(Boolean));
  if (!allowed.has(card.user_id) || !allowed.has(card.industry_user)) {
    throw new Error("That score card is not on this shop.");
  }
  if (Number(card.industry_id) !== opts.industryId) {
    throw new Error("That score card is not on the selected industry.");
  }
  return {
    industryId: Number(card.industry_id),
    cardName: card.card_name,
    industryName: card.industry_name,
  };
}
