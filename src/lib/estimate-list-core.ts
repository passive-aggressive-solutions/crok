/**
 * Estimates list order, and which project rows belong on that list.
 * Status order is won, then lost, then estimate.
 * Active and closed are real job statuses and follow those three.
 * Date uses the record's created time. A missing time falls back to year and number.
 *
 * Accept copies a proposal onto a job and leaves the proposal as status
 * estimate with bid_state accepted. That proposal is the won proposal.
 * The job row (status won, active, or closed) belongs on Jobs.
 */

export const ESTIMATE_SORTS = ["date-desc", "date-asc", "status"] as const;
export type EstimateSort = (typeof ESTIMATE_SORTS)[number];

/**
 * Shop project rows for the estimates list and the jobs list.
 * $1 data owner, $2 true when every status is wanted, $3 status list,
 * $4 ilike pattern or null, $5 limit.
 */
export const PROJECT_LIST_SQL = `select * from projects
  where user_id = $1
    and ($2::boolean or coalesce(nullif(btrim(status), ''), 'estimate') = any($3::text[]))
    and (
      $4::text is null
      or number ilike $4
      or estimate_number ilike $4
      or coalesce(name, '') ilike $4
      or coalesce(client, '') ilike $4
    )
  order by year desc, seq desc
  limit $5`;

export function isProposalStatus(status: string | null | undefined): boolean {
  return ((status || "estimate").trim() || "estimate") === "estimate";
}

/** Accepted proposals wear the won label. The stored status stays estimate. */
export function proposalListStatus(row: { status?: string | null; bidState?: string | null }): string {
  const status = (row.status || "estimate").trim() || "estimate";
  if (status === "estimate" && row.bidState === "accepted") return "won";
  return status;
}

export async function readProjectList<T>(
  q: (text: string, params?: unknown[]) => Promise<T[]>,
  input: { userId: string; statuses: readonly string[]; like: string | null; limit: number },
): Promise<T[]> {
  const statuses = input.statuses.map((status) => status.trim()).filter(Boolean);
  return q(PROJECT_LIST_SQL, [
    input.userId,
    statuses.length === 0,
    statuses.length ? [...statuses] : ["estimate"],
    input.like,
    input.limit,
  ]);
}

const STATUS_ORDER = ["won", "lost", "estimate", "active", "closed"] as const;

export function estimateStatusRank(status: string): number {
  const i = STATUS_ORDER.indexOf(status as (typeof STATUS_ORDER)[number]);
  return i < 0 ? STATUS_ORDER.length : i;
}

export function isEstimateSort(value: string): value is EstimateSort {
  return (ESTIMATE_SORTS as readonly string[]).includes(value);
}

type Row = {
  status: string;
  createdAt?: string | null;
  year: number;
  number: string;
};

function byDate(a: Row, b: Row, dir: 1 | -1): number {
  const ad = a.createdAt || "";
  const bd = b.createdAt || "";
  if (ad !== bd) return ad < bd ? -dir : dir;
  if (a.year !== b.year) return a.year < b.year ? -dir : dir;
  return a.number < b.number ? -dir : dir;
}

export function sortEstimates<T extends Row>(jobs: readonly T[], sort: EstimateSort): T[] {
  const copy = [...jobs];
  if (sort === "date-asc") copy.sort((a, b) => byDate(a, b, 1));
  else if (sort === "status") copy.sort((a, b) => estimateStatusRank(a.status) - estimateStatusRank(b.status) || byDate(a, b, -1));
  else copy.sort((a, b) => byDate(a, b, -1));
  return copy;
}
