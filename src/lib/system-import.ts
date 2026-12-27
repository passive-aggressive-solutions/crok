/**
 * System import on Diagnostics > Deploys > Developer > Import.
 * Reading is the Diagnostics seat. Changes are the software owner, IT admin, and developer.
 * Adding files is a major import: it spends a system.import step-up grant
 * (passkey first) in the same transaction as the write, and every file is
 * virus-scanned before it is stored.
 *
 * The analysis uses this shop's default local model through the local gateway
 * (OLLAMA_URL). Grok and hosted models are never called from here.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import type { Query } from "@/lib/approvals-settings";
import { withInstallScope } from "@/lib/shop-scope";
import {
  ANALYSIS_SYSTEM,
  SYSTEM_IMPORT_ACTION,
  SystemImportError,
  analysisPrompt,
  assertLocalModelId,
  normalizeModel,
  parseModelReply,
  rulesModel,
  type BusinessModel,
  type ImportDeskView,
  type ImportDetail,
} from "@/lib/system-import-core";
import {
  addFiles,
  analysisInput,
  approveModel,
  approveTask,
  buildTasks,
  createImport,
  queueTask,
  readImport,
  readImportDesk,
  saveAnswers,
  saveModel,
  type ImportActor,
} from "@/lib/system-import-store";

async function actor(userId: string): Promise<ImportActor> {
  const { isShowcaseRead } = await import("@/lib/showcase.server");
  if (await isShowcaseRead(userId)) {
    return { signedIn: true, installOps: false, canWrite: false, userId };
  }
  const { diagnosticsSeatFor } = await import("@/lib/install-ops.server");
  const { diagnosticsRead, diagnosticsWrite } = await import("@/lib/install-ops");
  const seat = await diagnosticsSeatFor(userId);
  return { signedIn: true, installOps: diagnosticsRead(seat), canWrite: diagnosticsWrite(seat), userId };
}

function friendly(err: unknown): never {
  if (err instanceof Error) throw new Error(err.message);
  throw new Error("System import could not finish.");
}

async function inScope<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  return withInstallScope((tx) => fn((text, params) => tx.query(text, params ?? []))).catch(friendly);
}

const importId = z.string().max(64);

export const getImportDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ImportDeskView> => {
    const who = await actor(context.userId);
    return inScope((q) => readImportDesk(q, who));
  });

export const getImportDetail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId }))
  .handler(async ({ context, data }): Promise<ImportDetail> => {
    const who = await actor(context.userId);
    return inScope((q) => readImport(q, who, data.id));
  });

export const createSystemImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ name: z.string().max(200) }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    const { shopIdFor } = await import("@/lib/access");
    const shopId = await shopIdFor(context.userId).catch(() => "");
    return inScope((q) => createImport(q, who, { name: data.name, shopId }));
  });

const FileInput = z.object({ filename: z.string().max(300), b64: z.string().max(14_500_000) });

/** Adds uploaded files. Step-up first, then the scan, then the insert, all in one transaction. */
export const addSystemImportFiles = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId, files: z.array(FileInput).min(1).max(12), grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    const files = data.files.map((f) => ({ filename: f.filename, bytes: new Uint8Array(Buffer.from(f.b64, "base64")) }));
    return inScope(async (q) => {
      const { value } = await commitMajorStep(q, context.userId, SYSTEM_IMPORT_ACTION, data.grantId ?? "", process.env, data.id, () =>
        addFiles(q, who, data.id, files),
      );
      return value;
    });
  });

/** Creates an import holding the made-up sample business. Same step-up and scan as an upload. */
export const addSampleSystemImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId, grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    const { sampleFiles, SAMPLE_ANSWERS } = await import("@/lib/system-import-sample");
    return inScope(async (q) => {
      const { value } = await commitMajorStep(q, context.userId, SYSTEM_IMPORT_ACTION, data.grantId ?? "", process.env, data.id, async () => {
        const added = await addFiles(q, who, data.id, sampleFiles());
        await q(`update system_imports set synthetic = true where id = $1`, [data.id]);
        await saveAnswers(q, who, data.id, SAMPLE_ANSWERS);
        return added;
      });
      return value;
    });
  });

export const saveImportAnswers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId, answers: z.record(z.string(), z.string().max(4_000)) }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return inScope((q) => saveAnswers(q, who, data.id, data.answers));
  });

async function localModelFor(userId: string): Promise<string> {
  const [{ shopIdFor }, { shopScopedQuery }, { defaultLocalModel }] = await Promise.all([
    import("@/lib/access"),
    import("@/lib/shop-scope"),
    import("@/lib/ai-chat-core"),
  ]);
  const shopId = await shopIdFor(userId);
  return assertLocalModelId(await defaultLocalModel(shopScopedQuery(shopId, userId), shopId));
}

function replyText(data: unknown): string {
  const d = (data ?? {}) as { message?: { content?: unknown }; response?: unknown };
  return String(d.message?.content ?? d.response ?? "");
}

/**
 * Builds a new model version. engine "local" asks the local model and falls back to the
 * rules analysis, with a note, when the model is off or answers something unusable.
 */
export const analyzeSystemImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId, engine: z.enum(["local", "rules"]).default("local") }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    const input = await inScope((q) => analysisInput(q, who, data.id));
    let model: BusinessModel = rulesModel(input.name, input.answers, input.tables);
    let source: "local-model" | "rules" = "rules";
    let modelName = "";
    let note = data.engine === "rules" ? "Rules analysis, as asked." : "";
    if (data.engine === "local") {
      try {
        modelName = await localModelFor(context.userId);
        const { ollamaRequest } = await import("@/lib/ollama");
        const reply = await ollamaRequest(
          "/api/chat",
          {
            model: modelName,
            stream: false,
            format: "json",
            options: { temperature: 0 },
            messages: [
              { role: "system", content: ANALYSIS_SYSTEM },
              { role: "user", content: analysisPrompt(input.name, input.answers, input.files) },
            ],
          },
          { userId: context.userId },
        );
        const fromModel = normalizeModel(parseModelReply(replyText(reply)));
        if (!fromModel.entities.length && !fromModel.workflows.length) throw new SystemImportError(400, "The local model found nothing to model.");
        if (!fromModel.business.name) fromModel.business.name = input.name;
        model = fromModel;
        source = "local-model";
      } catch (err) {
        note = "Local model not used (" + (err instanceof Error ? err.message : "no answer").slice(0, 200) + "). Rules analysis used instead.";
        modelName = "";
      }
    }
    return inScope((q) => saveModel(q, who, data.id, { model, source, modelName, note }));
  });

export const approveSystemImportModel = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId, modelId: z.string().max(64) }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return inScope((q) => approveModel(q, who, data.id, data.modelId));
  });

export const buildSystemImportTasks = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: importId }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return inScope((q) => buildTasks(q, who, data.id));
  });

export const approveSystemImportTask = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ taskId: z.string().max(64) }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return inScope((q) => approveTask(q, who, data.taskId));
  });

export const queueSystemImportTask = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ taskId: z.string().max(64), tier: z.enum(["fast", "heavy", "big"]).default("fast") }))
  .handler(async ({ context, data }) => {
    const who = await actor(context.userId);
    return inScope((q) => queueTask(q, who, data.taskId, data.tier));
  });
