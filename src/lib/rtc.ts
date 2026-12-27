import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireModuleEdit, requireModuleRead } from "@/lib/module-access";

export type GroupCallGate = {
  available: boolean;
  reachable: boolean;
  detail: string;
};

export type OpenGroupCall = {
  threadId: number;
  startedBy: string;
  count: number;
};

/** Whether group meetings should show. Hidden when LiveKit is unset or down. */
export const groupCallStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<GroupCallGate> => {
    await requireModuleRead(context.userId, "chat", "Chat");
    const { readGroupCallGate } = await import("@/lib/rtc.server");
    return readGroupCallGate();
  });

export const listOpenGroupCalls = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<OpenGroupCall[]> => {
    await requireModuleRead(context.userId, "chat", "Chat");
    const { openCallsFor } = await import("@/lib/rtc.server");
    return openCallsFor(context.userId);
  });

export const leaveGroupCall = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ conversationId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    await requireModuleRead(context.userId, "chat", "Chat");
    const { leaveGroupCallFor } = await import("@/lib/rtc.server");
    return leaveGroupCallFor(context.userId, data.conversationId);
  });

export const endGroupCall = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ conversationId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { endGroupCallFor } = await import("@/lib/rtc.server");
    return endGroupCallFor(context.userId, data.conversationId);
  });

export const muteGroupMember = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      conversationId: z.number().int().positive(),
      userId: z.string().min(1).max(200),
    }),
  )
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { muteGroupMemberFor } = await import("@/lib/rtc.server");
    return muteGroupMemberFor(context.userId, data.conversationId, data.userId);
  });

export const removeGroupMember = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      conversationId: z.number().int().positive(),
      userId: z.string().min(1).max(200),
    }),
  )
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { removeGroupMemberFor } = await import("@/lib/rtc.server");
    return removeGroupMemberFor(context.userId, data.conversationId, data.userId);
  });
