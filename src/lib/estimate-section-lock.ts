/**
 * Lock or unlock one estimate section.
 * One statement updates that row's lock flag. It does not reload the
 * estimate and it does not reprice lines.
 * The same shop scope and the same bid rules as opening the draft:
 * the row belongs to this shop, a submitted or accepted bid is refused,
 * and a won copy is refused. An active or closed job can still change.
 */

import { assertProposalEditable } from "./accepted-estimate-lock.ts";

export type SectionLockQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type SectionLockResult = {
  id: number;
  projectId: number;
  number: string;
  locked: boolean;
};

type LockRow = {
  project_id: number;
  number: string;
  status: string | null;
  bid_state: string | null;
  section_id: number | null;
  updated_id: number | null;
  locked: boolean | null;
};

function refOf(ref: string): { text: string; id: number | null } {
  let text = ref;
  try {
    text = decodeURIComponent(ref);
  } catch {
    text = ref;
  }
  text = text.trim();
  if (!/^\d+$/.test(text)) return { text, id: null };
  const id = Number(text);
  return { text, id: Number.isSafeInteger(id) ? id : null };
}

function onFlag(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

const LOCK_SQL = `
with target as (
  select p.id as project_id,
         p.number,
         p.status,
         p.bid_state,
         s.id as section_id
    from projects p
    left join estimate_sections s
      on s.project_id = p.id
     and s.user_id = p.user_id
     and s.id = $2
   where p.user_id = $1
     and (
       p.number = $3
       or p.estimate_number = $3
       or ($4::int is not null and p.id = $4)
     )
   order by case
     when p.number = $3 then 0
     when p.estimate_number = $3 then 1
     else 2
   end
   limit 1
),
updated as (
  update estimate_sections s
     set locked = $5
    from target t
   where s.id = t.section_id
     and s.user_id = $1
     and s.project_id = t.project_id
     and (
       (t.status = 'estimate' and coalesce(t.bid_state, 'draft') not in ('published', 'accepted'))
       or (t.status <> 'estimate' and t.status <> 'won')
     )
  returning s.id, s.project_id, s.locked
)
select t.project_id,
       t.number,
       t.status,
       t.bid_state,
       t.section_id,
       u.id as updated_id,
       u.locked as locked
  from target t
  left join updated u on u.id = t.section_id
`;

/**
 * Set the section lock for this shop. `userId` is the data owner the edit
 * middleware already resolved, never a shop id from the client.
 * Throws the same errors as the old load-and-guard path.
 */
export async function applySectionLock(
  query: SectionLockQuery,
  input: { userId: string; ref: string; sectionId: number; locked: boolean },
): Promise<SectionLockResult> {
  const ref = refOf(input.ref);
  const rows = await query<LockRow>(LOCK_SQL, [input.userId, input.sectionId, ref.text, ref.id, input.locked]);
  const row = rows[0];
  if (!row) throw new Error("Job not found");
  assertProposalEditable(row.status, row.bid_state);
  if (row.section_id == null || row.updated_id == null) throw new Error("Section not found");
  return {
    id: Number(row.section_id),
    projectId: Number(row.project_id),
    number: row.number,
    locked: onFlag(row.locked),
  };
}
