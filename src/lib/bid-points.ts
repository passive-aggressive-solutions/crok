import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { discardUpload, readOwnedUpload } from "@/lib/file-chunks";
import { FileScanError } from "@/lib/file-scan";
import { BidPointsError, COLUMN_KEYS, type ColumnMap } from "@/lib/bid-points-core";
import {
  acceptBidPointsFile,
  listBidPointDrafts,
  readBidPointsPreview,
  saveBidPointsMapping as storeMapping,
  startBidPointsBatch as stageBatch,
  type BidPointsActor,
  type Q,
} from "@/lib/bid-points-run";

/**
 * Points import server functions. Each one is signed in and checks
 * Estimator, Chief estimator, Admin, or Owner on the server.
 * Phase 1 previews a staged batch. It does not commit.
 */

const Index = z.number().int().nonnegative().nullable();
const Mapping = z.object({
  tag: Index,
  pointType: Index,
  equipment: Index,
  area: Index,
  system: Index,
  zone: Index,
  qty: Index,
  description: Index,
});

const Setup = z.object({
  projectId: z.number().int().positive(),
  marking: z.enum(["Internal", "CUI", "CUI//SP-EXPT", "ITAR", "EAR"]),
  documents: z.object({
    points: z.boolean(),
    equipment: z.boolean(),
    specs: z.boolean(),
    drawings: z.boolean(),
  }),
  primary: z.enum(["points", "equipment", "specs", "drawings"]),
  definitions: z.object({
    area: z.string().max(240),
    system: z.string().max(240),
    zone: z.string().max(240),
  }),
  buildType: z.enum(["in-house", "external", "mixed"]),
});

function qOf(sql: Sql): Q {
  return (text, params) => sql.query(text, params);
}

function raise(err: unknown): never {
  if (err instanceof BidPointsError || err instanceof FileScanError) throw new Error(err.message);
  throw err;
}

async function actorFor(userId: string): Promise<BidPointsActor> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  return { userId, shopId, role: me.role, isOwner: me.isOwner };
}

export const getBidPointsDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const actor = await actorFor(context.userId);
      const sql = await getSql();
      const drafts = await listBidPointDrafts(qOf(sql), actor);
      return { drafts };
    } catch (err) {
      raise(err);
    }
  });

export const startBidPointsBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => Setup.parse(input))
  .handler(async ({ context, data }) => {
    try {
      const actor = await actorFor(context.userId);
      const sql = await getSql();
      return await stageBatch(qOf(sql), actor, data);
    } catch (err) {
      raise(err);
    }
  });

export const finishBidPointsUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const actor = await actorFor(context.userId);
      const assembled = await readOwnedUpload(context.userId, data.id);
      try {
        if (assembled.kind !== "shelf") throw new BidPointsError("Upload not found.");
        const batchId = Number(assembled.ref);
        if (!Number.isInteger(batchId) || batchId <= 0) throw new BidPointsError("Upload not found.");
        const sql = await getSql();
        return await acceptBidPointsFile(qOf(sql), actor, {
          batchId,
          filename: assembled.filename,
          bytes: assembled.buf,
        });
      } finally {
        await discardUpload(context.userId, data.id);
      }
    } catch (err) {
      raise(err);
    }
  });

export const saveBidPointsMapping = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.number().int().positive(), mapping: Mapping }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const actor = await actorFor(context.userId);
      const sql = await getSql();
      const mapping = {} as ColumnMap;
      for (const key of COLUMN_KEYS) mapping[key] = data.mapping[key];
      return await storeMapping(qOf(sql), actor, data.batchId, mapping);
    } catch (err) {
      raise(err);
    }
  });

export const getBidPointsPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    try {
      const actor = await actorFor(context.userId);
      const sql = await getSql();
      return await readBidPointsPreview(qOf(sql), actor, data.batchId);
    } catch (err) {
      raise(err);
    }
  });
