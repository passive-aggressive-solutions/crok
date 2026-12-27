import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import {
  BODY_MAX,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  FeedbackError,
  NOTE_MAX,
  deleteItem,
  editItem,
  getItem,
  isFeedbackAdmin,
  listItems,
  setStatus,
  setVote,
  submitItem,
  type FeedbackItem,
  type FeedbackViewer,
  type Query,
} from "@/lib/feedback-core";
import {
  FEEDBACK_FILE_ADD,
  FEEDBACK_FILE_B64_MAX,
  FEEDBACK_FILE_MAX,
  removeFeedbackFile as removeStoredFile,
  storeFeedbackFiles,
  type FeedbackUpload,
} from "@/lib/feedback-files-core";
import { acceptFeedbackFiles } from "@/lib/feedback-files";

/**
 * Feedback board server functions. Every call is signed in (authMiddleware),
 * resolves the caller's shop and admin flag on the server, and passes them to
 * feedback-core, which filters every statement by shop_id.
 */

async function viewerFor(userId: string): Promise<{ viewer: FeedbackViewer; q: Query }> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const who = await sql.query<{ name: string | null; email: string | null }>(
    `select name, email from "user" where id = $1 limit 1`,
    [userId],
  );
  const name = (who[0]?.name || who[0]?.email?.split("@")[0] || "Someone").trim();
  const q: Query = (text, params) => sql.query(text, params);
  return { viewer: { userId, shopId, isAdmin: isFeedbackAdmin(me), name }, q };
}

function friendly(err: unknown): never {
  if (err instanceof FeedbackError) throw new Error(err.message);
  throw err;
}

export type FeedbackBoard = { items: FeedbackItem[]; isAdmin: boolean };

export const getFeedbackBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<FeedbackBoard> => {
    const { viewer, q } = await viewerFor(context.userId);
    return { items: await listItems(q, viewer), isAdmin: viewer.isAdmin };
  });

const Id = z.string().uuid();
const Body = z.string().max(BODY_MAX * 2);
const FileIn = z.object({
  filename: z.string().min(1).max(180),
  base64: z.string().min(1).max(FEEDBACK_FILE_B64_MAX),
});
const Files = z.array(FileIn).max(FEEDBACK_FILE_MAX);

function uploadsFrom(files: { filename: string; base64: string }[] | undefined): FeedbackUpload[] {
  return (files ?? []).map((file) => ({
    filename: file.filename,
    bytes: new Uint8Array(Buffer.from(file.base64, "base64")),
  }));
}

export const submitFeedback = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(FEEDBACK_KINDS), body: Body, files: Files.optional() }))
  .handler(async ({ context, data }) => {
    const { viewer } = await viewerFor(context.userId);
    const incoming = uploadsFrom(data.files);
    try {
      const prepared = await acceptFeedbackFiles({ count: 0, bytes: 0 }, incoming);
      return await withTransaction(async (tx) => {
        const q: Query = (text, params) => tx.query(text, params);
        const item = await submitItem(q, viewer, data);
        if (!prepared.length) return item;
        return storeFeedbackFiles(
          q,
          viewer,
          item.id,
          prepared.map((file) => ({ filename: file.filename, bytes: file.bytes })),
        );
      });
    } catch (err) {
      friendly(err);
    }
  });

export const addFeedbackFiles = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, files: Files.min(1) }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    try {
      const item = await getItem(q, viewer, data.id);
      if (!item.canEdit) throw new FeedbackError(FEEDBACK_FILE_ADD);
      const prepared = await acceptFeedbackFiles(
        {
          count: item.files.length,
          bytes: item.files.reduce((sum, file) => sum + file.sizeBytes, 0),
        },
        uploadsFrom(data.files),
      );
      return await withTransaction(async (tx) =>
        storeFeedbackFiles(
          (text, params) => tx.query(text, params),
          viewer,
          data.id,
          prepared.map((file) => ({ filename: file.filename, bytes: file.bytes })),
        ),
      );
    } catch (err) {
      friendly(err);
    }
  });

export const removeFeedbackFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, fileId: Id }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return removeStoredFile(q, viewer, data.id, data.fileId).catch(friendly);
  });

export const editFeedback = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, kind: z.enum(FEEDBACK_KINDS).optional(), body: Body }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return editItem(q, viewer, data).catch(friendly);
  });

export const deleteFeedback = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return deleteItem(q, viewer, data).catch(friendly);
  });

export const voteFeedback = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, on: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return setVote(q, viewer, data).catch(friendly);
  });

export const setFeedbackStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: Id,
      status: z.enum(FEEDBACK_STATUSES),
      adminNote: z.string().max(NOTE_MAX * 2).optional(),
      duplicateOf: Id.optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer, q } = await viewerFor(context.userId);
    return setStatus(q, viewer, data).catch(friendly);
  });
