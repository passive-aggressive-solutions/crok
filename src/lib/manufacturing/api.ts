/**
 * Signed-in manufacturing desks. The module gate runs before a folder is returned.
 * A closed module returns the unknown-path 404.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { shopScopedQuery, withShopScope } from "@/lib/shop-scope";
import { readManufacturingDesk, runManufacturingMenu } from "./desk.ts";
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND } from "../module-gate.ts";
import { MANUFACTURING_AREAS, manufacturingAreaLevel, manufacturingLevel, type ManufacturingActor } from "./roles.ts";
import {
  actionNeeds,
  addDiscipline,
  createWorkOrder,
  createWorkOrderShell,
  ensureDisciplines,
  listWorkOrderShells,
  listWorkOrders,
  moveWorkOrder,
  readPoolPrefixes,
  readReleaseSettings,
  releaseWorkOrder,
  savePoolPrefixes,
  saveReleaseSettings,
  searchWorkOrderJobs,
  setWorkOrderType,
  readWorkOrderDue,
  setWorkOrderDue,
  updateWorkOrderDetails,
} from "./work-orders.ts";
import {
  assignShellToWorkOrder,
  deleteBomLines,
  listBomLines,
  listKitShells,
  listPickBins,
  pickBomLine,
  searchHandoffTargets,
  sendToManufacturing,
} from "./bom.ts";
import { createShortageRequests } from "./supply.ts";
import { routingLevelAllows } from "./routing-core.ts";
import { canSetUlAuthorized, parseKa, type SccrInput } from "./ul-core.ts";
import {
  deleteUlLabels,
  importLabelRanges,
  issueUlLabel,
  readSccr,
  readUlDesk,
  receiveLabelRanges,
  saveSccr,
  saveUlComponent,
  saveUlProgram,
  setUlAuthorized,
  setWorkOrderProgram,
  signUlCheck,
  ulReleaseMessages,
  voidUlLabels,
} from "./ul.ts";
import {
  copyTemplateOntoWorkOrder,
  deleteRoutingTemplates,
  importRoutingTemplates,
  listJobRoutingSteps,
  listRoutingTemplates,
  listWorkOrderSteps,
  readRoutingTemplate,
  readTraveler,
  saveRoutingTemplate,
  setWorkOrderStepStatus,
} from "./routing.ts";
import { inShopTransaction } from "../shop-tx.ts";
import { QC_FILE_B64_MAX, isNcrDisposition, isQcKind, isQcResult } from "./qc-core.ts";
import {
  addQcCheckFile,
  attachQcTemplate,
  deleteQcTemplates,
  importQcTemplates,
  listQcCheckFiles,
  listQcTemplates,
  listWorkOrderChecks,
  readQcTemplate,
  recordQcCheck,
  saveQcTemplate,
} from "./qc.ts";
import {
  addNcrVisit,
  askNcrClose,
  deleteNcrs,
  importNcrs,
  listNcrs,
  raiseNcr,
  readNcr,
  setNcrDisposition,
} from "./ncr.ts";

const deskId = z.enum(["manufacture", "receiving", "shipping"]);
const menuId = z.enum(["open", "new", "release", "inspect", "put-away", "ship", "void"]);

async function actorFor(userId: string): Promise<ManufacturingActor> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const rows = await withShopScope(shopId, userId, (tx) =>
    tx.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, me.role],
    ),
  );
  const access: Record<string, string | undefined> = { ...me.access };
  for (const area of MANUFACTURING_AREAS) {
    if (access[area] == null) {
      const fromRole = manufacturingLevel(rows[0]?.defaults, area);
      if (fromRole) access[area] = fromRole;
    }
  }
  return {
    userId,
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    access,
  };
}

export const readManufacturingDeskFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ moduleId: deskId }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    return readManufacturingDesk(sql, actor, data.moduleId);
  });

export const runManufacturingMenuFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ moduleId: deskId, action: menuId }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    return runManufacturingMenu(sql, actor, data.moduleId, data.action);
  });

async function manufactureLevel(userId: string) {
  const actor = await actorFor(userId);
  const shopId = await shopIdFor(userId);
  const sql = await getSql();
  const gate = await readManufacturingDesk(sql, actor, "manufacture");
  // Bill of material reads supply (shortage links, stock). Those tables are forced to the shop.
  const q = shopScopedQuery(shopId, userId);
  if (isModuleNotFound(gate)) return { closed: true as const, actor, shopId, sql, q, level: "none" as const };
  return { closed: false as const, actor, shopId, sql, q, level: manufacturingAreaLevel(actor, "manufacture") };
}

export const readWorkOrderDeskFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed) return MODULE_NOT_FOUND;
    const q = opened.q;
    const [orders, disciplines, settings, prefixes] = await Promise.all([
      listWorkOrders(q, opened.shopId),
      ensureDisciplines(q, opened.shopId),
      readReleaseSettings(q, opened.shopId),
      readPoolPrefixes(q, opened.shopId),
    ]);
    return { level: opened.level, orders, disciplines, prefixes, ...settings };
  });

export const createWorkOrderFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        title: z.string().min(1).max(160),
        woType: z.enum(["ul", "general"]),
        discipline: z.string().min(1).max(40),
        kind: z.enum(["job", "stock"]),
        fieldJobId: z.number().int().positive().nullable(),
        shellId: z.number().int().positive().nullable().optional(),
        parentWoId: z.number().int().positive().nullable().optional(),
        amount: z.number().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    const order = await createWorkOrder(opened.q, {
      shopId: opened.shopId,
      userId: context.userId,
      title: data.title,
      woType: data.woType,
      discipline: data.discipline,
      kind: data.kind,
      fieldJobId: data.kind === "stock" ? null : data.fieldJobId,
      projectId: null,
      shellId: data.shellId ?? null,
      parentWoId: data.parentWoId ?? null,
      amount: data.amount ?? null,
    });
    return order;
  });

export const workOrderActionFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive(),
        action: z.enum(["release", "start", "qc", "complete", "close", "hold", "resume", "set-type"]),
        woType: z.enum(["ul", "general"]).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, data.action)) return MODULE_NOT_FOUND;
    const q = opened.q;
    if (data.action === "set-type") {
      if (!data.woType) return MODULE_NOT_FOUND;
      return setWorkOrderType(q, opened.shopId, context.userId, data.id, data.woType);
    }
    if (data.action === "release") return releaseWorkOrder(q, opened.shopId, context.userId, data.id);
    return moveWorkOrder(q, opened.shopId, context.userId, data.id, data.action);
  });

export const saveWorkOrderSettingsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        releaseApproval: z.boolean(),
        releaseThreshold: z.number().nullable(),
        disciplineCode: z.string().max(40).optional(),
        disciplineLabel: z.string().max(80).optional(),
        ulPrefix: z.string().max(8).optional(),
        generalPrefix: z.string().max(8).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "settings")) return MODULE_NOT_FOUND;
    const q = opened.q;
    const settings = await saveReleaseSettings(q, opened.shopId, context.userId, {
      releaseApproval: data.releaseApproval,
      releaseThreshold: data.releaseThreshold,
    });
    const currentPrefixes = await readPoolPrefixes(q, opened.shopId);
    const prefixes = await savePoolPrefixes(q, opened.shopId, {
      ul: data.ulPrefix ?? currentPrefixes.ul,
      general: data.generalPrefix ?? currentPrefixes.general,
    });
    if (data.disciplineCode && data.disciplineLabel) await addDiscipline(q, opened.shopId, data.disciplineCode, data.disciplineLabel);
    return { ...settings, prefixes, disciplines: await ensureDisciplines(q, opened.shopId) };
  });

export const searchWorkOrderJobsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ q: z.string().max(80) }).parse(input ?? { q: "" }))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return searchWorkOrderJobs(opened.q, opened.shopId, data.q);
  });

export const listWorkOrderShellsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return listWorkOrderShells(opened.q, opened.shopId, data.fieldJobId);
  });

export const createWorkOrderShellFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: z.number().int().positive(), name: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return createWorkOrderShell(opened.q, { shopId: opened.shopId, fieldJobId: data.fieldJobId, name: data.name });
  });

export const updateWorkOrderDetailsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive(),
        amount: z.number().nullable(),
        shellId: z.number().int().positive().nullable(),
        parentWoId: z.number().int().positive().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return updateWorkOrderDetails(opened.q, {
      shopId: opened.shopId,
      userId: context.userId,
      id: data.id,
      amount: data.amount,
      shellId: data.shellId,
      parentWoId: data.parentWoId,
    });
  });

export const readWorkOrderDueFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return { dueOn: await readWorkOrderDue(opened.q, opened.shopId, data.id) };
  });

export const setWorkOrderDueFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.number().int().positive(), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return { dueOn: await setWorkOrderDue(opened.q, opened.shopId, context.userId, data.id, data.dueOn) };
  });

const handoffSource = z.enum(["job", "estimate", "shell"]);

export const readWorkOrderBomFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ workOrderId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    const lines = await listBomLines(opened.q, opened.shopId, data.workOrderId);
    const material = await assertModuleOpen(opened.sql, "material");
    return { lines, purchasingOpen: !isModuleNotFound(material) };
  });

export const createShortageRequestsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      workOrderId: z.number().int().positive(),
      lineIds: z.array(z.number().int().positive()).min(1).max(200),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => createShortageRequests(q, opened.actor, opened.shopId, data.workOrderId, data.lineIds), { shopId: opened.shopId, userId: context.userId });
  });

export const listKitShellsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ projectId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return listKitShells(opened.q, opened.shopId, data.projectId);
  });

export const searchHandoffTargetsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ source: handoffSource, q: z.string().max(80) }).parse(input ?? { source: "estimate", q: "" }))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return searchHandoffTargets(opened.q, opened.shopId, data.source, data.q);
  });

export const sendToManufacturingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        source: handoffSource,
        projectId: z.number().int().positive().nullable(),
        fieldJobId: z.number().int().positive().nullable(),
        shellId: z.number().int().positive().nullable(),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      sendToManufacturing(
        q,
        {
          shopId: opened.shopId,
          userId: context.userId,
          source: data.source,
          projectId: data.projectId,
          fieldJobId: data.fieldJobId,
          shellId: data.shellId,
        },
        { userId: context.userId, grantId: data.grantId ?? "", env: process.env },
      ),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const assignShellToWorkOrderFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        workOrderId: z.number().int().positive(),
        shellId: z.number().int().positive(),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      assignShellToWorkOrder(q, opened.shopId, data.workOrderId, data.shellId, {
        userId: context.userId,
        grantId: data.grantId ?? "",
        env: process.env,
      }),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const listPickBinsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ lineId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => listPickBins(q, opened.shopId, data.lineId), { shopId: opened.shopId, userId: context.userId });
  });

export const pickWorkOrderBomFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      lineId: z.number().int().positive(),
      qty: z.number().positive(),
      binId: z.number().int().positive().nullable().optional(),
      override: z.boolean().optional(),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    if (data.override && !actionNeeds(opened.level, "close")) return MODULE_NOT_FOUND;
    return inShopTransaction(
      (q) => pickBomLine(q, opened.shopId, context.userId, data.lineId, data.qty, {
        binId: data.binId ?? null,
        override: data.override === true,
        step: { userId: context.userId, grantId: data.grantId ?? "", env: process.env },
      }),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const deleteWorkOrderBomFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        workOrderId: z.number().int().positive(),
        lineIds: z.array(z.number().int().positive()).min(1).max(500),
        bulk: z.boolean(),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "new")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      deleteBomLines(q, opened.shopId, data.workOrderId, data.lineIds, {
        userId: context.userId,
        grantId: data.grantId ?? "",
        env: process.env,
      }, data.bulk),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

const templateStep = z.object({
  title: z.string().min(1).max(120),
  detail: z.string().max(300),
});

export const listRoutingTemplatesFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "view")) return MODULE_NOT_FOUND;
    return listRoutingTemplates(opened.q, opened.shopId);
  });

export const readRoutingTemplateFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "view")) return MODULE_NOT_FOUND;
    const found = await readRoutingTemplate(opened.q, opened.shopId, data.id);
    if (!found) return MODULE_NOT_FOUND;
    return found;
  });

export const saveRoutingTemplateFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive().nullable(),
        discipline: z.string().min(1).max(40),
        name: z.string().min(1).max(80),
        steps: z.array(templateStep).min(1).max(40),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "edit")) return MODULE_NOT_FOUND;
    return saveRoutingTemplate(opened.q, opened.shopId, context.userId, data, data.id);
  });

export const deleteRoutingTemplatesFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ids: z.array(z.number().int().positive()).min(1).max(200),
        bulk: z.boolean(),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "edit")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      deleteRoutingTemplates(q, opened.shopId, data.ids, {
        userId: context.userId,
        grantId: data.grantId ?? "",
        env: process.env,
      }, data.bulk),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const importRoutingTemplatesFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ text: z.string().min(1).max(20000), grantId: z.string().max(80).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "edit")) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      importRoutingTemplates(q, opened.shopId, context.userId, data.text, {
        userId: context.userId,
        grantId: data.grantId ?? "",
        env: process.env,
      }),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const copyRoutingTemplateFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ workOrderId: z.number().int().positive(), templateId: z.number().int().positive() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "edit")) return MODULE_NOT_FOUND;
    return copyTemplateOntoWorkOrder(opened.q, opened.shopId, data.workOrderId, data.templateId);
  });

export const listWorkOrderStepsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ workOrderId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "view")) return MODULE_NOT_FOUND;
    return listWorkOrderSteps(opened.q, opened.shopId, data.workOrderId);
  });

export const setWorkOrderStepStatusFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ stepId: z.number().int().positive(), status: z.enum(["open", "in_progress", "done", "hold"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "edit")) return MODULE_NOT_FOUND;
    return setWorkOrderStepStatus(opened.q, opened.shopId, data.stepId, data.status, context.userId);
  });

export const readTravelerFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ workOrderId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "view")) return MODULE_NOT_FOUND;
    return readTraveler(opened.q, opened.shopId, data.workOrderId);
  });

export const listJobRoutingStepsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fieldJobId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !routingLevelAllows(opened.level, "view")) return MODULE_NOT_FOUND;
    return { steps: await listJobRoutingSteps(opened.q, opened.shopId, data.fieldJobId) };
  });

function manufactureEdit(level: string): boolean {
  return level === "edit" || level === "admin";
}

function ulStep(userId: string, grantId: string | undefined) {
  return { userId, grantId: grantId ?? "", env: process.env };
}

const sccrFields = z.object({
  workOrderId: z.number().int().positive(),
  voltage: z.string().max(12),
  availableKa: z.string().max(12),
  mainKa: z.string().max(12),
  mainPart: z.string().max(80),
  branchKa: z.string().max(12),
  branchPart: z.string().max(80),
  letThroughKa: z.string().max(12),
  notes: z.string().max(400),
});

function sccrInput(data: z.infer<typeof sccrFields>): SccrInput & { voltage: number | null; mainPart: string; branchPart: string; notes: string } {
  return {
    voltage: parseKa(data.voltage),
    availableKa: parseKa(data.availableKa),
    mainKa: parseKa(data.mainKa),
    mainPart: data.mainPart,
    branchKa: parseKa(data.branchKa),
    branchPart: data.branchPart,
    letThroughKa: data.letThroughKa.trim() ? parseKa(data.letThroughKa) : null,
    notes: data.notes,
  };
}

export const readUlDeskFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || opened.level === "none") return MODULE_NOT_FOUND;
    return readUlDesk(opened.q, opened.shopId, context.userId, opened.actor.role);
  });

export const readUlGateFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ workOrderId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || opened.level === "none") return MODULE_NOT_FOUND;
    return { reasons: await ulReleaseMessages(opened.q, opened.shopId, data.workOrderId) };
  });

export const saveUlProgramFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number().int().positive().nullable(),
      code: z.string().max(20),
      name: z.string().max(80),
      notes: z.string().max(400),
      active: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return saveUlProgram(opened.q, opened.shopId, context.userId, data);
  });

export const saveUlComponentFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number().int().positive().nullable(),
      programId: z.number().int().positive(),
      partNumber: z.string().max(80),
      description: z.string().max(160),
      manufacturer: z.string().max(80),
      fileRef: z.string().max(80),
      listingRef: z.string().max(80),
      notes: z.string().max(400),
      status: z.enum(["approved", "revoked"]),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return saveUlComponent(opened.q, opened.shopId, context.userId, data);
  });

export const setWorkOrderProgramFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ workOrderId: z.number().int().positive(), programId: z.number().int().positive().nullable() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    await setWorkOrderProgram(opened.q, opened.shopId, data.workOrderId, data.programId);
    return { ok: true as const };
  });

export const readSccrFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ workOrderId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || opened.level === "none") return MODULE_NOT_FOUND;
    const found = await readSccr(opened.q, opened.shopId, data.workOrderId);
    if (!found) return MODULE_NOT_FOUND;
    return found;
  });

export const saveSccrFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => sccrFields.parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    const input = sccrInput(data);
    if (data.availableKa.trim() && input.availableKa == null) throw new Error("Enter the available fault current in kA.");
    if (data.mainKa.trim() && input.mainKa == null) throw new Error("Enter the main device rating in kA.");
    if (data.branchKa.trim() && input.branchKa == null) throw new Error("Enter the lowest component rating in kA.");
    if (data.letThroughKa.trim() && input.letThroughKa == null) throw new Error("Enter the let-through in kA.");
    if (data.voltage.trim() && input.voltage == null) throw new Error("Enter the voltage.");
    return saveSccr(opened.q, opened.shopId, context.userId, data.workOrderId, input);
  });

export const signUlCheckFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ workOrderId: z.number().int().positive(), code: z.string().max(40), note: z.string().max(200) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    await signUlCheck(opened.q, opened.shopId, context.userId, data.workOrderId, data.code, data.note);
    return { ok: true as const };
  });

export const setUlAuthorizedFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ userId: z.string().min(1).max(80), authorized: z.boolean(), note: z.string().max(200) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !canSetUlAuthorized(opened.actor.role)) return MODULE_NOT_FOUND;
    await inShopTransaction((q) =>
      setUlAuthorized(q, opened.shopId, { userId: context.userId, role: opened.actor.role }, data.userId, data.authorized, data.note),
      { shopId: opened.shopId, userId: context.userId },
    );
    return { ok: true as const };
  });

export const receiveUlLabelsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      programId: z.number().int().positive(),
      prefix: z.string().max(12),
      start: z.number().int().positive(),
      end: z.number().int().positive(),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      receiveLabelRanges(
        q,
        opened.shopId,
        context.userId,
        data.programId,
        [{ prefix: data.prefix, start: data.start, end: data.end }],
        ulStep(context.userId, data.grantId),
      ),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const importUlLabelsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      programId: z.number().int().positive(),
      text: z.string().min(1).max(20000),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      importLabelRanges(q, opened.shopId, context.userId, data.programId, data.text, ulStep(context.userId, data.grantId)),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const issueUlLabelFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      labelId: z.number().int().positive(),
      workOrderId: z.number().int().positive(),
      panel: z.string().max(40),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return issueUlLabel(opened.q, opened.shopId, context.userId, data.labelId, data.workOrderId, data.panel);
  });

export const voidUlLabelsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ids: z.array(z.number().int().positive()).min(1).max(200),
      reason: z.string().max(200),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      voidUlLabels(q, opened.shopId, context.userId, data.ids, data.reason, ulStep(context.userId, data.grantId)),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

export const deleteUlLabelsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ids: z.array(z.number().int().positive()).min(1).max(200),
      bulk: z.boolean(),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) =>
      deleteUlLabels(q, opened.shopId, context.userId, data.ids, ulStep(context.userId, data.grantId), data.bulk),
      { shopId: opened.shopId, userId: context.userId },
    );
  });

function qcStep(userId: string, grantId: string | undefined) {
  return { userId, grantId: grantId ?? "", env: process.env };
}

export const listQcTemplatesFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return listQcTemplates(opened.q, opened.shopId, context.userId);
  });

export const readQcTemplateFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    const row = await readQcTemplate(opened.q, opened.shopId, data.id);
    if (!row) return MODULE_NOT_FOUND;
    return row;
  });

export const saveQcTemplateFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number().int().positive().nullable(),
      name: z.string().min(1).max(120),
      kind: z.enum(["general", "ul_508a"]),
      notes: z.string().max(500).optional(),
      requiredForUl: z.boolean(),
      requireUlInspector: z.boolean(),
      items: z.array(z.object({ label: z.string().min(1).max(160), detail: z.string().max(300).optional(), required: z.boolean() })).min(1).max(40),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level) || !isQcKind(data.kind)) return MODULE_NOT_FOUND;
    const id = await saveQcTemplate(opened.q, opened.shopId, context.userId, {
      name: data.name,
      kind: data.kind,
      notes: data.notes ?? "",
      requiredForUl: data.requiredForUl,
      requireUlInspector: data.requireUlInspector,
      items: data.items.map((item) => ({ label: item.label, detail: item.detail ?? "", required: item.required })),
    }, data.id);
    return { id };
  });

export const importQcTemplatesFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ text: z.string().min(1).max(20000), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => importQcTemplates(q, opened.shopId, context.userId, data.text, qcStep(context.userId, data.grantId)), { shopId: opened.shopId, userId: context.userId });
  });

export const deleteQcTemplatesFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ids: z.array(z.number().int().positive()).min(1).max(200),
      bulk: z.boolean(),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => deleteQcTemplates(q, opened.shopId, data.ids, qcStep(context.userId, data.grantId), data.bulk), { shopId: opened.shopId, userId: context.userId });
  });

export const listWorkOrderChecksFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ workOrderId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return listWorkOrderChecks(opened.q, opened.shopId, data.workOrderId);
  });

export const attachQcTemplateFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      workOrderId: z.number().int().positive(),
      templateId: z.number().int().positive(),
      routingStepId: z.number().int().positive().nullable(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return attachQcTemplate(opened.q, opened.shopId, context.userId, data.workOrderId, data.templateId, data.routingStepId);
  });

export const recordQcCheckFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      checkId: z.number().int().positive(),
      result: z.enum(["pass", "fail", "na"]),
      notes: z.string().max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level) || !isQcResult(data.result)) return MODULE_NOT_FOUND;
    return recordQcCheck(opened.q, opened.shopId, context.userId, data.checkId, data.result, data.notes);
  });

export const listQcCheckFilesFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ checkId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return listQcCheckFiles(opened.q, opened.shopId, data.checkId);
  });

export const addQcCheckFileFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      checkId: z.number().int().positive(),
      filename: z.string().min(1).max(180),
      bytes: z.string().min(1).max(QC_FILE_B64_MAX),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    const bytes = Buffer.from(data.bytes, "base64");
    return addQcCheckFile(opened.q, opened.shopId, context.userId, data.checkId, data.filename, bytes);
  });

export const listNcrsFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    return listNcrs(opened.q, opened.shopId);
  });

export const readNcrFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !actionNeeds(opened.level, "open")) return MODULE_NOT_FOUND;
    const row = await readNcr(opened.q, opened.shopId, data.id);
    if (!row) return MODULE_NOT_FOUND;
    return row;
  });

export const raiseNcrFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      title: z.string().min(1).max(160),
      description: z.string().max(2000),
      workOrderId: z.number().int().positive().nullable(),
      qcCheckId: z.number().int().positive().nullable(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return raiseNcr(opened.q, {
      shopId: opened.shopId,
      userId: context.userId,
      title: data.title,
      description: data.description,
      workOrderId: data.workOrderId,
      qcCheckId: data.qcCheckId,
    });
  });

export const setNcrDispositionFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number().int().positive(),
      disposition: z.enum(["use_as_is", "rework", "repair", "scrap", "return_to_vendor"]),
      note: z.string().min(1).max(500),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level) || !isNcrDisposition(data.disposition)) return MODULE_NOT_FOUND;
    return setNcrDisposition(opened.q, opened.shopId, context.userId, data.id, data.disposition, data.note);
  });

export const addNcrVisitFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive(), note: z.string().min(1).max(500) }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return addNcrVisit(opened.q, opened.shopId, context.userId, data.id, data.note);
  });

export const askNcrCloseFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive(), note: z.string().min(3).max(500) }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return askNcrClose(opened.q, opened.shopId, context.userId, data.id, data.note);
  });

export const importNcrsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ text: z.string().min(1).max(20000), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => importNcrs(q, opened.shopId, context.userId, data.text, qcStep(context.userId, data.grantId)), { shopId: opened.shopId, userId: context.userId });
  });

export const deleteNcrsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      ids: z.array(z.number().int().positive()).min(1).max(200),
      bulk: z.boolean(),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const opened = await manufactureLevel(context.userId);
    if (opened.closed || !manufactureEdit(opened.level)) return MODULE_NOT_FOUND;
    return inShopTransaction((q) => deleteNcrs(q, opened.shopId, data.ids, qcStep(context.userId, data.grantId), data.bulk), { shopId: opened.shopId, userId: context.userId });
  });
