import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";

/**
 * Is this browser on the home network or overlay VPN? Mail tabs hide when not.
 * Not a mail module: it answers only true or false and reads no mail.
 * The server still refuses mail off-network (server/middleware/crok-mail-network.ts).
 */
export const getMailReach = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
  const { requestMailNetwork } = await import("@/lib/mail-network.server");
  const decision = await requestMailNetwork();
  return { onNetwork: decision.allowed };
});
