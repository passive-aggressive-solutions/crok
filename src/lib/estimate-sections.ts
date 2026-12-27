import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { noteChange } from "@/lib/changelog";
import { assertProposalEditable, proposalIsEditable, proposalLockedError } from "@/lib/accepted-estimate-lock";
import { applyLineReorder, applySectionLocks, applySectionReorder } from "@/lib/estimate-reorder-db";
import { stripWrappingQuotes } from "@/lib/imported-quotes";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { jobEditMiddleware } from "@/lib/job-scope";
import { dbSource, getPglite, getSql, withTransaction } from "@/lib/db";
import { applySectionLock } from "@/lib/estimate-section-lock";
import { loadJobForUser } from "@/lib/jobs";
import { applyEstimateSectionRemove } from "@/lib/estimate-section-remove";
import { inShopTransaction } from "@/lib/shop-tx";
import {
  SECTION_DESCRIPTION_MAX,
  SECTION_PASTE_CAP,
  canonicalSectionName,
  cleanSectionName,
  nextSectionSort,
  orderKeepsLocks,
  orderedSections,
  sectionNameTaken,
  sectionNamesFromInput,
} from "@/lib/estimate-sections-core";
import { insertEstimateSections, listEstimateSections } from "@/lib/estimate-sections-db";

async function openDraft(userId: string, ref: string) {
  const job = await loadJobForUser(userId, ref);
  assertProposalEditable(job.status, job.bidState);
  return job;
}

export const addEstimateSection = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), name: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const named = cleanSectionName(data.name);
    if (!named.ok) throw new Error(named.error);
    const name = canonicalSectionName(named.name);
    if (sectionNameTaken(name, job.sections ?? [])) throw new Error("That section is already on this estimate.");
    const sql = await getSql();
    const sort = nextSectionSort(job.sections ?? []);
    const isDefault = (job.sections ?? []).length === 0;
    await sql`
      insert into estimate_sections (user_id, project_id, name, sort_order, is_default, business_pct)
      values (${context.userId}, ${job.id}, ${name}, ${sort}, ${isDefault}, ${job.businessPct || 0})
    `;
    return loadJobForUser(context.userId, job.number);
  });

export const renameEstimateSection = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), id: z.number(), name: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const named = cleanSectionName(data.name);
    if (!named.ok) throw new Error(named.error);
    const name = canonicalSectionName(named.name);
    const current = (job.sections ?? []).find((section) => section.id === data.id);
    if (!current) throw new Error("Section not found");
    if (current.locked) throw new Error("That section is locked.");
    if (sectionNameTaken(name, job.sections ?? [], data.id)) throw new Error("That section is already on this estimate.");
    const sql = await getSql();
    await sql`
      update estimate_sections set name = ${name}
      where id = ${data.id} and project_id = ${job.id} and user_id = ${context.userId}
    `;
    return loadJobForUser(context.userId, job.number);
  });

const orderIds = z.array(z.number().int().positive()).min(1).max(2000);

export const reorderEstimateSections = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), ids: orderIds, expected: orderIds }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const known = orderedSections(job.sections ?? []);
    if (!orderKeepsLocks(known, data.ids)) throw new Error("That section is locked.");
    const wrote = await inSectionTransaction((tx) =>
      applySectionReorder(tx, {
        projectId: job.id,
        userId: context.userId,
        expectedIds: data.expected,
        ids: data.ids,
      }),
    );
    if (wrote.updated) {
      await noteChange(context.actorUserId, "estimate", `{who} reordered sections on estimate ${job.number}.`);
    }
    return loadJobForUser(context.userId, job.number);
  });

export const setSectionLock = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), id: z.number(), locked: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    return applySectionLock(sql.query, {
      userId: context.userId,
      ref: data.ref,
      sectionId: data.id,
      locked: data.locked,
    });
  });

export const reorderEstimateLines = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        sectionId: z.number().int().positive(),
        ids: orderIds,
        expected: orderIds,
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const wrote = await inSectionTransaction((tx) =>
      applyLineReorder(tx, {
        projectId: job.id,
        userId: context.userId,
        sectionId: data.sectionId,
        expectedIds: data.expected,
        ids: data.ids,
      }),
    );
    if (wrote.updated) {
      await noteChange(context.actorUserId, "estimate", `{who} reordered lines on estimate ${job.number}.`);
    }
    return loadJobForUser(context.userId, job.number);
  });

export const setAllSectionLocks = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), locked: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const wrote = await inSectionTransaction((tx) =>
      applySectionLocks(tx, {
        projectId: job.id,
        userId: context.userId,
        locked: data.locked,
      }),
    );
    if (wrote.updated) {
      const verb = data.locked ? "locked" : "unlocked";
      await noteChange(
        context.actorUserId,
        "estimate",
        `{who} ${verb} every section on estimate ${job.number}.`,
      );
    }
    return loadJobForUser(context.userId, job.number);
  });

export const removeEstimateSection = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number(),
      confirmName: z.string().max(80),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const proof = await inShopTransaction((q) =>
      applyEstimateSectionRemove(q, context.userId, job, data, process.env, context.actorUserId),
    );
    return { job: await loadJobForUser(context.userId, job.number), proof };
  });

type SectionTx = {
  query: <T>(text: string, params?: unknown[]) => Promise<T[]>;
};

/** One transaction on Postgres and on the preview database. Rolls back every insert when any insert fails. */
async function inSectionTransaction<T>(fn: (tx: SectionTx) => Promise<T>): Promise<T> {
  if (dbSource !== "postgres") {
    const pg = await getPglite();
    return pg.transaction(async (tx) =>
      fn({
        query: async <TRow>(text: string, params?: unknown[]) => (await tx.query(text, params)).rows as TRow[],
      }),
    );
  }
  return withTransaction(async (tx) => fn(tx));
}

export const addEstimateSections = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => {
    const parsed = z
      .object({
        ref: z.string().min(1),
        names: z.array(z.string()).max(SECTION_PASTE_CAP),
      })
      .safeParse(input);
    if (!parsed.success) {
      const tooBig = parsed.error.issues.some((issue) => issue.code === "too_big");
      throw new Error(tooBig ? `Paste ${SECTION_PASTE_CAP} sections or fewer.` : "Name the section.");
    }
    return { ref: parsed.data.ref, names: sectionNamesFromInput(parsed.data) };
  })
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await openDraft(context.userId, data.ref);
    await inSectionTransaction(async (tx) => {
      await tx.query(`select id from projects where id = $1 for update`, [job.id]);
      const existing = await listEstimateSections(tx, job.id);
      await insertEstimateSections(tx, {
        canEdit: context.estimateCanEdit,
        userId: context.userId,
        projectId: job.id,
        existing,
        names: data.names,
      });
    });
    return loadJobForUser(context.userId, job.number);
  });

export const saveSectionDescription = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number().int().positive(),
      description: z.string().max(SECTION_DESCRIPTION_MAX),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    if (!(job.sections ?? []).some((section) => section.id === data.id)) throw new Error("Section not found");
    const description = stripWrappingQuotes(data.description).trim();
    const sql = await getSql();
    await sql`
      update estimate_sections set description = ${description}
      where id = ${data.id} and project_id = ${job.id} and user_id = ${context.userId}
    `;
    return loadJobForUser(context.userId, job.number);
  });

export const saveSectionProposalNotes = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number().int().positive(),
      proposalNotes: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    if (!proposalIsEditable(job.status, job.bidState)) throw proposalLockedError();
    const section = (job.sections ?? []).find((row) => row.id === data.id);
    if (!section) throw new Error("Section not found");
    if (section.locked) throw proposalLockedError();
    const sql = await getSql();
    await sql`
      update estimate_sections set proposal_notes = ${data.proposalNotes}
      where id = ${data.id} and project_id = ${job.id} and user_id = ${context.userId}
    `;
    return loadJobForUser(context.userId, job.number);
  });

export const saveSectionPrintImages = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number().int().positive(),
      printImages: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    if (!proposalIsEditable(job.status, job.bidState)) throw proposalLockedError();
    const section = (job.sections ?? []).find((row) => row.id === data.id);
    if (!section) throw new Error("Section not found");
    if (section.locked) throw proposalLockedError();
    const sql = await getSql();
    await sql`
      update estimate_sections set print_images = ${data.printImages}
      where id = ${data.id} and project_id = ${job.id} and user_id = ${context.userId}
    `;
    return loadJobForUser(context.userId, job.number);
  });

export const saveSectionMultiplier = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number().int().positive(),
      businessPct: z.number().min(0).max(10),
      businessMaterial: z.boolean(),
      businessLabor: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const sql = await getSql();
    await sql`
      update estimate_sections
      set business_pct = ${data.businessPct},
          business_material = ${data.businessMaterial},
          business_labor = ${data.businessLabor},
          business_rest = false
      where id = ${data.id} and project_id = ${job.id} and user_id = ${context.userId}
    `;
    await sql`
      update projects set business_from_sections = true
      where id = ${job.id} and user_id = ${context.userId}
    `;
    return loadJobForUser(context.userId, job.number);
  });

/** Section hours for Inhouse management and Field management. Used when that method is by the hour. */
export const saveSectionManagementHours = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number().int().positive(),
      inhouseHours: z.number().min(0),
      fieldHours: z.number().min(0),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await openDraft(context.userId, data.ref);
    const sql = await getSql();
    await sql`
      update estimate_sections
      set inhouse_hours = ${data.inhouseHours},
          field_hours = ${data.fieldHours}
      where id = ${data.id} and project_id = ${job.id} and user_id = ${context.userId}
    `;
    return loadJobForUser(context.userId, job.number);
  });
