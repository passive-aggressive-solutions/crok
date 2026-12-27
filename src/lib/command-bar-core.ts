/**
 * Command bar: screens the caller can open, and estimate / job / part rows
 * on their shop only. The shop id always comes from the server. A caller
 * cannot name another company, and a screen that is off contributes nothing.
 */
import type { Query } from "./accounting-core.ts";
import { isProposalStatus, proposalListStatus } from "./estimate-list-core.ts";
import { jobOwnerInShop } from "./job-guard-core.ts";
import { canOpenScreen, SCREENS, type AppScreen, type RoleGrants } from "./screens.ts";

export const COMMAND_JOB_ID = "crok.command.job";
export const COMMAND_JOB_NUMBER = "crok.command.job-number";
export const COMMAND_PART = "crok.command.part";

export type CommandCaller = {
  isOwner: boolean;
  isDeveloper: boolean;
  installOps?: boolean;
  role?: string;
  access: Record<string, string>;
  grants: RoleGrants;
};

export type CommandKind = "screen" | "estimate" | "job" | "part";

export type CommandHit = {
  kind: CommandKind;
  id: string;
  label: string;
  hint: string;
  href: string;
};

export type RecordGate = {
  estimates: boolean;
  jobs: boolean;
  parts: boolean;
};

const SCREEN_CAP = 12;
const RECORD_CAP = 8;

export function likePattern(raw: string): string | null {
  const q = raw.trim().slice(0, 80).replace(/[%_\\]/g, "");
  if (!q) return null;
  return `%${q}%`;
}

function screenHref(screen: AppScreen): string {
  return screen.query ? `${screen.path}?${screen.query}` : screen.path;
}

export function commandScreens(caller: CommandCaller, text: string): CommandHit[] {
  const needle = text.trim().toLowerCase();
  const hits: CommandHit[] = [];
  for (const screen of SCREENS) {
    // S-140 is the old assemblies URL. It redirects to Material (S-130).
    if (screen.no === 140) continue;
    if (!canOpenScreen(caller, screen)) continue;
    const href = screenHref(screen);
    if (needle && !`${screen.label} ${href}`.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: "screen",
      id: String(screen.no),
      label: screen.label,
      hint: href,
      href,
    });
    if (hits.length >= SCREEN_CAP) break;
  }
  return hits;
}

/** Detail screens. A list the person cannot open does not contribute rows. */
export function recordGate(caller: CommandCaller): RecordGate {
  const open = (no: number) => {
    const screen = SCREENS.find((item) => item.no === no);
    return screen ? canOpenScreen(caller, screen) : false;
  };
  return {
    estimates: open(120),
    jobs: open(410),
    parts: open(130),
  };
}

/**
 * A field job is on this shop when its shop id matches, or it has no shop id
 * and its user id is one of this shop's people. Another company's shop id
 * never matches, even when the user id is also on this list.
 */
export function commandJobOnShop(
  job: { userId?: string | null; shopId?: string | null },
  scope: { shopId: string; users: readonly string[] },
): boolean {
  const shop = String(job.shopId ?? "").trim();
  if (shop) return shop === scope.shopId;
  return jobOwnerInShop(job.userId, scope.users);
}

type EstimateRow = {
  number: string;
  name: string;
  client: string;
  user_id: string;
  status: string;
  bid_state: string;
};
type JobRow = { id: number; number: string; name: string; client: string; user_id: string; shop_id: string | null };
type PartRow = { id: number; part_number: string; description: string; user_id: string };

export async function searchCommandRecords(
  q: Query,
  input: {
    text: string;
    gate: RecordGate;
    shopId: string;
    shopUsers: readonly string[];
    estimateDataUserId: string;
  },
): Promise<CommandHit[]> {
  const like = likePattern(input.text);
  if (!like) return [];
  const hits: CommandHit[] = [];
  const scope = { shopId: input.shopId, users: input.shopUsers };

  if (input.gate.estimates && input.estimateDataUserId) {
    const rows = await q<EstimateRow>(
      `select number, coalesce(name, '') as name, coalesce(client, '') as client, user_id,
              coalesce(nullif(btrim(status), ''), 'estimate') as status,
              coalesce(nullif(btrim(bid_state), ''), 'draft') as bid_state
         from projects
        where user_id = $1
          and coalesce(nullif(btrim(status), ''), 'estimate') = 'estimate'
          and (
            number ilike $2
            or coalesce(estimate_number, '') ilike $2
            or coalesce(name, '') ilike $2
            or coalesce(client, '') ilike $2
          )
        order by year desc nulls last, seq desc nulls last
        limit ${RECORD_CAP}`,
      [input.estimateDataUserId, like],
    );
    for (const row of rows) {
      if (row.user_id !== input.estimateDataUserId) continue;
      if (!isProposalStatus(row.status)) continue;
      const number = String(row.number);
      const won = proposalListStatus({ status: row.status, bidState: row.bid_state }) === "won";
      hits.push({
        kind: "estimate",
        id: number,
        label: row.name.trim() || number,
        hint: won ? `${number} · Won` : number,
        href: `/jobs/${encodeURIComponent(number)}`,
      });
    }
  }

  if (input.gate.jobs && input.shopId) {
    const rows = await q<JobRow>(
      `select id, number, coalesce(name, '') as name, coalesce(client, '') as client, user_id, shop_id
         from field_jobs
        where (
            shop_id = $1
            or (coalesce(btrim(shop_id), '') = '' and user_id = any($2::text[]))
          )
          and (
            number ilike $3
            or coalesce(name, '') ilike $3
            or coalesce(client, '') ilike $3
          )
        order by created_at desc
        limit ${RECORD_CAP}`,
      [input.shopId, [...input.shopUsers], like],
    );
    for (const row of rows) {
      if (!commandJobOnShop({ userId: row.user_id, shopId: row.shop_id }, scope)) continue;
      const number = String(row.number);
      hits.push({
        kind: "job",
        id: String(row.id),
        label: row.name.trim() || number,
        hint: number,
        href: "/field?tab=jobs",
      });
    }
  }

  if (input.gate.parts && input.shopId) {
    const rows = await q<PartRow>(
      `select id, coalesce(part_number, '') as part_number, coalesce(description, '') as description, user_id
         from parts
        where user_id = $1
          and (
            coalesce(part_number, '') ilike $2
            or coalesce(description, '') ilike $2
            or coalesce(mfg_part, '') ilike $2
          )
        order by part_number, description
        limit ${RECORD_CAP}`,
      [input.shopId, like],
    );
    for (const row of rows) {
      if (row.user_id !== input.shopId) continue;
      const number = row.part_number.trim();
      hits.push({
        kind: "part",
        id: String(row.id),
        label: number || row.description,
        hint: row.description,
        href: "/material",
      });
    }
  }

  return hits;
}
