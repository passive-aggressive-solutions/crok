import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { ensureConnectors } from "@/lib/connectors/load";
import { CONNECT_PROVIDERS } from "@/lib/connectors/types";
import { disconnectConnection, listConnections, pullConnection, saveConnection } from "@/lib/import-connect-core";
import { ImportError, assertImportAdmin, type ImportActor } from "@/lib/shared-import-meta";

/**
 * Live connection server functions. Each one is signed in and checks Owner or
 * Admin before the core runs. The status never includes a secret.
 */

const Provider = z.enum(CONNECT_PROVIDERS);

function friendly(err: unknown): never {
  if (err instanceof ImportError) throw new Error(err.message);
  throw err;
}

async function actorFor(userId: string): Promise<ImportActor> {
  const installed = ensureConnectors();
  if (!installed.length) throw new ImportError("That connection is not installed.");
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const actor: ImportActor = { userId, shopId, role: me.role, isOwner: me.isOwner };
  assertImportAdmin(actor);
  return actor;
}

function qOf(sql: Sql) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

export const getImportConnections = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const sql = await getSql();
    return { connections: await listConnections(qOf(sql), actor).catch(friendly) };
  });

export const saveImportConnection = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      provider: Provider,
      credentials: z.record(z.string().max(40), z.string().max(500)),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    await saveConnection(qOf(sql), actor, data.provider, data.credentials).catch(friendly);
    return { ok: true as const };
  });

export const disconnectImportConnection = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ provider: Provider }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    await disconnectConnection(qOf(sql), actor, data.provider).catch(friendly);
    return { ok: true as const };
  });

export const pullImportConnection = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ provider: Provider }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    return pullConnection(qOf(sql), actor, data.provider).catch(friendly);
  });
