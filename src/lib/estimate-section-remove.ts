/**
 * Remove one estimate section. Lines move to the section that remains.
 * When those lines exist and step-up is on, the grant is checked before any write.
 *
 * The grant row belongs to the signed-in person (`actorUserId`). The section
 * row belongs to the shop (`dataUserId`). On a shared estimate those ids differ.
 */
import { commitMajorStep, type MajorProof, type Q } from "./auth/mfa-methods-core.ts";
import {
  linesHeldBySection,
  sectionAfterRemove,
  sectionRemoveConfirmed,
  type EstimateSection,
} from "./estimate-sections-core.ts";

export async function applyEstimateSectionRemove(
  q: Q,
  dataUserId: string,
  job: {
    id: number;
    sections?: readonly EstimateSection[] | null;
    items: readonly { estimateSectionId?: number | null }[];
  },
  data: { id: number; confirmName: string; grantId?: string },
  env: Record<string, string | undefined>,
  actorUserId: string,
): Promise<MajorProof | null> {
  const sections = job.sections ?? [];
  const section = sections.find((row) => row.id === data.id);
  if (!section) throw new Error("Section not found");
  if (!sectionRemoveConfirmed(data.confirmName)) throw new Error("Type YES to remove it. Nothing was removed.");
  const next = sectionAfterRemove(sections, data.id);
  const held = linesHeldBySection(job.items, data.id);
  if (held && !next) throw new Error("Keep this section. It is the only place for these lines.");
  if (held && next) {
    const committed = await commitMajorStep(
      q,
      actorUserId,
      "section.remove",
      data.grantId ?? "",
      env,
      `${job.id}:${data.id}`,
      async () => {
        await q(
          `update line_items set estimate_section_id = $1 where project_id = $2 and estimate_section_id = $3`,
          [next.id, job.id, data.id],
        );
        if (section.isDefault) {
          await q(`update estimate_sections set is_default = (id = $1) where project_id = $2`, [next.id, job.id]);
        }
        await q(`delete from estimate_sections where id = $1 and project_id = $2 and user_id = $3`, [
          data.id,
          job.id,
          dataUserId,
        ]);
      },
    );
    return committed.proof;
  }
  if (section.isDefault && next) {
    await q(`update estimate_sections set is_default = (id = $1) where project_id = $2`, [next.id, job.id]);
  }
  await q(`delete from estimate_sections where id = $1 and project_id = $2 and user_id = $3`, [
    data.id,
    job.id,
    dataUserId,
  ]);
  return null;
}
