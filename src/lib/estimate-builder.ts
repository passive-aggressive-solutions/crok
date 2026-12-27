/**
 * Estimate builder API. Viewers can read the canvas. Editors of the estimate
 * can change it. A future bulk import of the amps chart must use the MFA
 * step-up in docs/mfa-step-up.md. This module does not import a chart.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertProposalEditable, proposalIsEditable, proposalRecordLocked } from "@/lib/accepted-estimate-lock";
import { catalogOwner } from "@/lib/catalog-owner";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { builderCanChange, LOAD_LINES_DRAFT_MESSAGE, type BuilderAttributes } from "@/lib/estimate-builder-core";
import { besideRoot } from "@/lib/estimate-builder-copy";
import type { EstimateLineOrder } from "@/lib/estimate-reorder";
import {
  addBuilderLink,
  applyBuilderSave,
  loadBuilderBoard,
  loadEstimateLines,
  loadSaveSnapshot,
  priceBuilderItems,
  moveBuilderItem,
  placeFromPart,
  removeBuilderItem,
  removeBuilderLink,
  updateBuilderAttrs,
  type BuilderQuery,
} from "@/lib/estimate-builder-db";
import {
  addFlowLink,
  addMuscleLink,
  createBuilderContainer,
  createBuilderShell as createBuilderShellRecord,
  deleteBuilderContainer,
  moveBuilderFrame,
  removeFlowLink,
  removeMuscleLink,
  updateBuilderAreaRecord,
  updateBuilderShellRecord,
  updateBuilderSystemRecord,
  updateBuilderZoneRecord,
  adoptShellEstimateLine,
  applyBuilderCopy,
  resizeBuilderFrame,
  saveShellWorkingCopy,
  writeLocalLabor,
  writeSettledPositions,
} from "@/lib/estimate-builder-hierarchy";
import { layoutBoardFrames } from "@/lib/estimate-builder-shell";
import { assertEstimateLineAdd } from "@/lib/estimate-line-guard";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { estimateEditMiddleware, estimateViewMiddleware } from "@/lib/estimate-scope";
import { catalogLineMisc } from "@/lib/misc-allowance";
import { requireTables } from "@/lib/schema-ready";
import { inShopTransaction } from "@/lib/shop-tx";

const refZ = z.string().trim().min(1).max(80);
const attrsZ = z.object({
  belongsTo: z.string().max(80),
  powerZone: z.string().max(80),
  loadAmps: z.number().finite().min(0).max(1_000_000),
  loadType: z.enum(["AC", "DC"]),
  qty: z.number().finite().positive().max(1_000_000),
  receives: z.array(z.string().max(80)).max(5),
  sends: z.array(z.string().max(80)).max(5),
  capabilities: z.array(z.object({ key: z.string().max(80), value: z.string().max(80) })).max(5),
});

type ProjectHit = { id: number; number: string; status: string | null; bid_state: string | null };

const BUILDER_TABLES = [
  "projects",
  "parts",
  "line_items",
  "estimate_sections",
  "estimate_builder_items",
  "estimate_builder_links",
  "estimate_builder_areas",
  "estimate_builder_systems",
  "estimate_builder_zones",
  "estimate_builder_shells",
  "estimate_builder_shell_attrs",
  "estimate_builder_muscles",
  "estimate_builder_muscle_entries",
  "estimate_builder_muscle_links",
  "estimate_builder_flow_links",
  "part_builder_capabilities",
];

async function openEstimate(userId: string, ref: string): Promise<{ q: BuilderQuery; project: ProjectHit }> {
  const sql = await getSql();
  const q: BuilderQuery = (text, params) => sql.query(text, params ?? []);
  await requireTables(q, BUILDER_TABLES, "The estimate builder");
  let trimmed = ref.trim();
  try {
    trimmed = decodeURIComponent(trimmed).trim();
  } catch {
    /* keep the raw ref */
  }
  let rows = await q<ProjectHit>(
    `select id, number, status, bid_state from projects where user_id = $1 and number = $2 limit 1`,
    [userId, trimmed],
  );
  if (!rows[0]) {
    rows = await q<ProjectHit>(
      `select id, number, status, bid_state from projects where user_id = $1 and estimate_number = $2 limit 1`,
      [userId, trimmed],
    );
  }
  if (!rows[0] && /^\d+$/.test(trimmed)) {
    rows = await q<ProjectHit>(
      `select id, number, status, bid_state from projects where user_id = $1 and id = $2 limit 1`,
      [userId, Number(trimmed)],
    );
  }
  const project = rows[0];
  if (!project) throw new Error("Job not found");
  return { q, project: { ...project, id: Number(project.id) } };
}

function assertWritable(canEdit: boolean, project: ProjectHit) {
  if (!canEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
  assertProposalEditable(project.status, project.bid_state);
}

async function present(
  q: BuilderQuery,
  userId: string,
  project: ProjectHit,
  canEdit: boolean,
) {
  const board = await loadBuilderBoard(q, userId, project.id);
  const lineRows = await q<{
    id: number;
    builder_item_id: number | null;
    estimate_section_id: number | null;
    sort_order: number;
  }>(
    `select id, builder_item_id, estimate_section_id, coalesce(sort_order, 0) as sort_order
       from line_items
      where user_id = $1 and project_id = $2
      order by sort_order, id`,
    [userId, project.id],
  );
  const lineOrder: EstimateLineOrder[] = lineRows.map((row) => ({
    lineId: Number(row.id),
    builderItemId: row.builder_item_id == null ? null : Number(row.builder_item_id),
    sectionId: row.estimate_section_id == null ? null : Number(row.estimate_section_id),
    sortOrder: Number(row.sort_order) || 0,
  }));
  const locked = proposalRecordLocked(project.status, project.bid_state);
  return {
    ...board,
    projectId: project.id,
    lineOrder,
    canEdit: builderCanChange(canEdit, locked),
    canLoadLines: canEdit && proposalIsEditable(project.status, project.bid_state),
  };
}

export const loadEstimateBuilder = createServerFn({ method: "GET" })
  .middleware([estimateViewMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const placeBuilderItem = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        partId: z.number().int().positive(),
        x: z.number().finite(),
        y: z.number().finite(),
        shellId: z.number().int().positive().nullable().optional(),
        /** No shell yet: make one first (and any missing Area 1, System 1, Zone 1) and place the part in it. */
        newShell: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const catalogUserId = await catalogOwner(context.actorUserId);
    const place = async (run: BuilderQuery, shellId: number | null) =>
      placeFromPart(run, {
        userId: context.userId,
        catalogUserId,
        projectId: project.id,
        partId: data.partId,
        x: data.x,
        y: data.y,
        shellId,
      });
    if (data.newShell && data.shellId == null) {
      await inShopTransaction(async (tx) => {
        const shellId = await createBuilderShellRecord(tx, { userId: context.userId, projectId: project.id });
        await place(tx, shellId);
      });
    } else {
      await place(q, data.shellId ?? null);
    }
    return present(q, context.userId, project, context.estimateCanEdit);
  });

/** One shell, made directly. Missing Area 1, System 1, and Zone 1 are made for it. */
export const createBuilderShell = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        zoneId: z.number().int().positive().optional(),
        name: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const shellId = await inShopTransaction((tx) =>
      createBuilderShellRecord(tx, { userId: context.userId, projectId: project.id, zoneId: data.zoneId, name: data.name }),
    );
    const board = await present(q, context.userId, project, context.estimateCanEdit);
    return { ...board, shellId };
  });

export const moveBuilderItemAt = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: refZ, itemId: z.number().int().positive(), x: z.number().finite(), y: z.number().finite() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await moveBuilderItem(q, { userId: context.userId, projectId: project.id, itemId: data.itemId, x: data.x, y: data.y });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const updateBuilderItem = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ, itemId: z.number().int().positive() }).and(attrsZ).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const attrs: BuilderAttributes = {
      belongsTo: data.belongsTo,
      powerZone: data.powerZone,
      loadAmps: data.loadAmps,
      loadType: data.loadType,
      qty: data.qty,
      receives: data.receives,
      sends: data.sends,
      capabilities: data.capabilities,
    };
    await updateBuilderAttrs(q, { userId: context.userId, projectId: project.id, itemId: data.itemId, attrs });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const removeBuilderItemFromCanvas = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ, itemId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await removeBuilderItem(q, { userId: context.userId, projectId: project.id, itemId: data.itemId });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const linkBuilderItems = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: refZ, fromId: z.number().int().positive(), toId: z.number().int().positive() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const linked = await addBuilderLink(q, {
      userId: context.userId,
      projectId: project.id,
      fromId: data.fromId,
      toId: data.toId,
    });
    if (!linked.ok) throw new Error(linked.error);
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const unlinkBuilderItems = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ, linkId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await removeBuilderLink(q, { userId: context.userId, projectId: project.id, linkId: data.linkId });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const saveBuilderToEstimate = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const snapshot = await loadSaveSnapshot(q, context.userId, project.id);
    const catalogUserId = await catalogOwner(context.actorUserId);
    const miscRows = await q<{ misc_pct: number | null }>(
      `select misc_pct from projects where id = $1`,
      [project.id],
    );
    const items = await priceBuilderItems(q, {
      shopId: catalogUserId,
      miscPct: miscRows[0]?.misc_pct == null ? undefined : Number(miscRows[0].misc_pct),
      items: snapshot.items,
      lines: snapshot.lines,
    });
    const result = await applyBuilderSave(q, {
      userId: context.userId,
      projectId: project.id,
      ...snapshot,
      items,
      miscFor: async (write) => {
        const decision = await catalogLineMisc(
          q,
          context.userId,
          write.sectionName,
          write.partNumber,
          write.partId,
          write.unitCost,
        );
        return { applies: decision.applies, base: decision.base };
      },
      guardNewLine: async (write) => {
        await assertEstimateLineAdd(q, context.userId, project.id, {
          section: write.sectionName,
          description: write.description,
          partNumber: write.partNumber,
          unitCost: write.unitCost,
          qty: write.qty,
        });
      },
    });
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} saved the builder onto estimate ${project.number}.`,
    );
    const board = await present(q, context.userId, project, context.estimateCanEdit);
    return { ...board, written: result.written, deleted: result.deleted, createdSections: result.createdSections };
  });

export const loadEstimateLinesIntoBuilder = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    if (!proposalIsEditable(project.status, project.bid_state)) throw new Error(LOAD_LINES_DRAFT_MESSAGE);
    const catalogUserId = await catalogOwner(context.actorUserId);
    const counts = await inShopTransaction((tx) =>
      loadEstimateLines(tx, {
        userId: context.userId,
        catalogUserId,
        projectId: project.id,
      }),
    );
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} loaded estimate lines onto the builder for ${project.number}.`,
    );
    const board = await present(q, context.userId, project, context.estimateCanEdit);
    return { ...board, ...counts };
  });

export const moveBuilderFrameAt = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        kind: z.enum(["area", "system", "zone", "shell"]),
        id: z.number().int().positive(),
        x: z.number().finite(),
        y: z.number().finite(),
        still: z
          .array(z.object({ kind: z.enum(["area", "system", "zone", "shell"]), id: z.number().int().positive() }))
          .max(500)
          .optional(),
        parentId: z.number().int().positive().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const boardNow = await loadBuilderBoard(q, context.userId, project.id);
    const boxes = layoutFromBoard(boardNow);
    const shown = boxes.find((box) => box.kind === data.kind && box.refId === data.id);
    const stored = storedOrigin(boardNow, data.kind, data.id);
    const point =
      data.kind === "shell" || !shown || !stored
        ? { x: data.x, y: data.y }
        : { x: stored.x + (data.x - shown.x), y: stored.y + (data.y - shown.y) };
    const hint = await moveBuilderFrame(q, {
      userId: context.userId,
      projectId: project.id,
      kind: data.kind,
      id: data.id,
      x: point.x,
      y: point.y,
      still: data.still,
      parentId: data.parentId,
    });
    await writeSettledPositions(q, context.userId, project.id, data.still ?? [], `${data.kind}-${data.id}`);
    const board = await present(q, context.userId, project, context.estimateCanEdit);
    return { ...board, hint };
  });

export const updateBuilderShell = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        shellId: z.number().int().positive(),
        name: z.string().max(80),
        shellType: z.string().max(40),
        zoneId: z.number().int().positive(),
        attributes: z.array(z.object({ key: z.string().max(80), value: z.string().max(80) })).max(12),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await updateBuilderShellRecord(q, { userId: context.userId, projectId: project.id, ...data });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const updateBuilderZone = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        zoneId: z.number().int().positive(),
        name: z.string().max(80),
        systemId: z.number().int().positive(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await updateBuilderZoneRecord(q, { userId: context.userId, projectId: project.id, ...data });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const updateBuilderSystem = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        systemId: z.number().int().positive(),
        name: z.string().max(80),
        areaId: z.number().int().positive(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await updateBuilderSystemRecord(q, { userId: context.userId, projectId: project.id, ...data });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const updateBuilderArea = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: refZ, areaId: z.number().int().positive(), name: z.string().max(80) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await updateBuilderAreaRecord(q, { userId: context.userId, projectId: project.id, ...data });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const createBuilderFrame = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        kind: z.enum(["area", "system", "zone"]),
        parentId: z.number().int().positive().optional(),
        name: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await createBuilderContainer(q, { userId: context.userId, projectId: project.id, ...data });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const deleteBuilderFrame = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        kind: z.enum(["area", "system", "zone", "shell"]),
        id: z.number().int().positive(),
        confirm: z.boolean().optional(),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const proof = await inShopTransaction(async (tx) => {
      const held = data.kind === "area" ? await areaHoldsSomething(tx, context.userId, project.id, data.id) : false;
      const run = () =>
        deleteBuilderContainer(tx, {
          userId: context.userId,
          projectId: project.id,
          kind: data.kind,
          id: data.id,
          confirm: data.confirm === true,
        });
      if (!held) {
        await run();
        return null;
      }
      const committed = await commitMajorStep(
        tx,
        context.actorUserId,
        "builder.area",
        data.grantId ?? "",
        process.env,
        `${project.id}:${data.id}`,
        run,
      );
      return committed.proof;
    });
    const board = await present(q, context.userId, project, context.estimateCanEdit);
    return { ...board, proof };
  });

/**
 * Copy a frame and everything inside it. One transaction. This is not a
 * major import, so it does not ask for step-up.
 */
export const copyBuilderFrame = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        kind: z.enum(["area", "system", "zone", "shell"]),
        id: z.number().int().positive(),
        mode: z.enum(["duplicate", "paste", "drop"]),
        targetKind: z.enum(["canvas", "area", "system", "zone", "shell"]).optional(),
        targetId: z.number().int().positive().nullable().optional(),
        x: z.number().finite().optional(),
        y: z.number().finite().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const boardNow = await loadBuilderBoard(q, context.userId, project.id);
    const boxes = layoutFromBoard(boardNow);
    const shown = boxes.find((box) => box.kind === data.kind && box.refId === data.id);
    if (!shown) throw new Error("That frame is not on this estimate.");
    const place = copyPlace(boardNow, boxes, shown, data);
    const copied = await inShopTransaction(async (tx) => {
      const created = await applyBuilderCopy(tx, {
        userId: context.userId,
        projectId: project.id,
        kind: data.kind,
        id: data.id,
        dx: place.dx,
        dy: place.dy,
        target: place.target,
      });
      await writeSettledPositions(tx, context.userId, project.id);
      return created;
    });
    await noteChange(context.actorUserId, "estimate", `{who} copied a builder frame on estimate ${project.number}.`);
    const board = await present(q, context.userId, project, context.estimateCanEdit);
    return { ...board, copiedId: copied.rootId, copiedKind: copied.rootKind };
  });

export const resizeBuilderFrameAt = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        kind: z.enum(["area", "system", "zone"]),
        id: z.number().int().positive(),
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite().positive().max(20000).nullable(),
        height: z.number().finite().positive().max(20000).nullable(),
        autoFit: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await inShopTransaction(async (tx) => {
      await resizeBuilderFrame(tx, {
        userId: context.userId,
        projectId: project.id,
        kind: data.kind,
        id: data.id,
        x: data.x,
        y: data.y,
        width: data.width,
        height: data.height,
        autoFit: data.autoFit,
      });
      await writeSettledPositions(tx, context.userId, project.id, [], data.autoFit ? null : `${data.kind}-${data.id}`);
    });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const linkBuilderFlow = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        kind: z.enum(["shell", "system"]),
        fromId: z.number().int().positive(),
        toId: z.number().int().positive(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await addFlowLink(q, { userId: context.userId, projectId: project.id, kind: data.kind, fromId: data.fromId, toId: data.toId });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const unlinkBuilderFlow = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ, linkId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await removeFlowLink(q, { userId: context.userId, projectId: project.id, linkId: data.linkId });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const linkBuilderMuscles = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        fromId: z.number().int().positive(),
        toId: z.number().int().positive(),
        complementPct: z.number().int(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await addMuscleLink(q, {
      userId: context.userId,
      projectId: project.id,
      fromId: data.fromId,
      toId: data.toId,
      complementPct: data.complementPct,
    });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const unlinkBuilderMuscleLink = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) => z.object({ ref: refZ, linkId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await removeMuscleLink(q, { userId: context.userId, projectId: project.id, linkId: data.linkId });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

const shellLineZ = z.object({
  itemId: z.number().int().positive().nullable(),
  partNumber: z.string().max(80),
  description: z.string().max(200),
  qty: z.number().finite().positive().max(1_000_000),
  unit: z.string().max(20),
  unitCost: z.number().finite().min(0).max(1_000_000_000),
  kind: z.enum(["part", "labor"]),
  labor: z
    .array(
      z.object({
        laborKey: z.string().trim().min(1).max(40),
        label: z.string().max(40),
        source: z.enum(["bucket", "standalone"]),
        hours: z.number().finite().min(0).max(1_000_000),
      }),
    )
    .max(12),
});

export const saveBuilderShellCopy = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        shellId: z.number().int().positive(),
        lines: z.array(shellLineZ).max(400),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await inShopTransaction((tx) =>
      saveShellWorkingCopy(tx, {
        userId: context.userId,
        projectId: project.id,
        shellId: data.shellId,
        lines: data.lines,
      }),
    );
    await noteChange(context.actorUserId, "estimate", `{who} saved a builder shell on estimate ${project.number}.`);
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const adoptBuilderShellLine = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        shellId: z.number().int().positive(),
        lineId: z.number().int().positive(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    const catalogUserId = await catalogOwner(context.actorUserId);
    await inShopTransaction((tx) =>
      adoptShellEstimateLine(tx, {
        userId: context.userId,
        catalogUserId,
        projectId: project.id,
        shellId: data.shellId,
        lineId: data.lineId,
      }),
    );
    return present(q, context.userId, project, context.estimateCanEdit);
  });

export const updateBuilderLocalLabor = createServerFn({ method: "POST" })
  .middleware([estimateEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: refZ,
        itemId: z.number().int().positive(),
        laborKey: z.string().trim().min(1).max(40),
        source: z.enum(["bucket", "standalone"]),
        hours: z.number().finite().min(0).max(1_000_000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, project } = await openEstimate(context.userId, data.ref);
    assertWritable(context.estimateCanEdit, project);
    await writeLocalLabor(q, { userId: context.userId, projectId: project.id, ...data });
    return present(q, context.userId, project, context.estimateCanEdit);
  });

type BoardSlice = {
  areas: { id: number; x: number; y: number; name: string; width: number | null; height: number | null }[];
  systems: { id: number; areaId: number; x: number; y: number; name: string; width: number | null; height: number | null }[];
  zones: { id: number; systemId: number; x: number; y: number; name: string; width: number | null; height: number | null }[];
  shells: { id: number; zoneId: number; x: number; y: number; name: string; sortOrder: number }[];
  flowLinks: { kind: "shell" | "system"; fromId: number; toId: number }[];
};

function layoutFromBoard(board: BoardSlice) {
  return layoutBoardFrames({
    areas: board.areas,
    systems: board.systems,
    zones: board.zones,
    shells: board.shells,
    flowLinks: board.flowLinks.filter((link) => link.kind === "shell").map((link) => ({ fromId: link.fromId, toId: link.toId })),
    items: [],
    muscles: [],
  });
}

function storedOrigin(board: BoardSlice, kind: "area" | "system" | "zone" | "shell", id: number): { x: number; y: number } | null {
  const row =
    kind === "area"
      ? board.areas.find((item) => item.id === id)
      : kind === "system"
        ? board.systems.find((item) => item.id === id)
        : kind === "zone"
          ? board.zones.find((item) => item.id === id)
          : board.shells.find((item) => item.id === id);
  return row ? { x: row.x, y: row.y } : null;
}

function copyPlace(
  board: BoardSlice,
  boxes: ReturnType<typeof layoutFromBoard>,
  shown: ReturnType<typeof layoutFromBoard>[number],
  data: {
    mode: "duplicate" | "paste" | "drop";
    kind: "area" | "system" | "zone" | "shell";
    targetKind?: "canvas" | "area" | "system" | "zone" | "shell";
    targetId?: number | null;
    x?: number;
    y?: number;
  },
): { dx: number; dy: number; target: { kind: "canvas" | "area" | "system" | "zone" | "shell"; id: number | null } } {
  if (data.mode === "drop") {
    return {
      dx: (data.x ?? shown.x) - shown.x,
      dy: (data.y ?? shown.y) - shown.y,
      target: { kind: data.targetKind ?? "canvas", id: data.targetId ?? null },
    };
  }
  if (data.mode === "duplicate") {
    const siblings = boxes.filter((box) => box.kind === shown.kind && box.parentId === shown.parentId && box.id !== shown.id);
    const shift = besideRoot(shown, siblings);
    return { ...shift, target: homeTarget(board, shown) };
  }
  const target = { kind: data.targetKind ?? "canvas", id: data.targetId ?? null };
  if (target.kind === "canvas" || shown.kind === "area") {
    const others = boxes.filter((box) => box.kind === "area" && box.id !== shown.id);
    return { ...besideRoot(shown, others), target: { kind: "canvas", id: null } };
  }
  const host = boxes.find((box) => box.kind === target.kind && box.refId === target.id);
  return {
    dx: host ? host.x + 32 - shown.x : 32,
    dy: host ? host.y + 48 - shown.y : 48,
    target,
  };
}

function homeTarget(
  board: BoardSlice,
  shown: { kind: "area" | "system" | "zone" | "shell"; refId: number },
): { kind: "canvas" | "area" | "system" | "zone" | "shell"; id: number | null } {
  if (shown.kind === "area") return { kind: "canvas", id: null };
  if (shown.kind === "system") return { kind: "area", id: board.systems.find((row) => row.id === shown.refId)?.areaId ?? null };
  if (shown.kind === "zone") return { kind: "system", id: board.zones.find((row) => row.id === shown.refId)?.systemId ?? null };
  return { kind: "zone", id: board.shells.find((row) => row.id === shown.refId)?.zoneId ?? null };
}

async function areaHoldsSomething(
  q: <T>(text: string, params?: unknown[]) => Promise<T[]>,
  userId: string,
  projectId: number,
  areaId: number,
): Promise<boolean> {
  const rows = await q<{ yes: boolean }>(
    `select (
        exists (select 1 from estimate_builder_systems where area_id = $1 and user_id = $2 and project_id = $3)
        or exists (
          select 1 from estimate_builder_zones z
          join estimate_builder_systems s on s.id = z.system_id
          where s.area_id = $1 and z.user_id = $2 and z.project_id = $3
        )
        or exists (
          select 1 from estimate_builder_shells h
          join estimate_builder_zones z on z.id = h.zone_id
          join estimate_builder_systems s on s.id = z.system_id
          where s.area_id = $1 and h.user_id = $2 and h.project_id = $3
        )
        or exists (
          select 1 from estimate_builder_items i
          join estimate_builder_shells h on h.id = i.shell_id
          join estimate_builder_zones z on z.id = h.zone_id
          join estimate_builder_systems s on s.id = z.system_id
          where s.area_id = $1 and i.user_id = $2 and i.project_id = $3
        )
      ) as yes`,
    [areaId, userId, projectId],
  );
  return rows[0]?.yes === true;
}
