import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { appsDataMiddleware } from "@/lib/module-access";

/**
 * Whether office autosave can mint a ticket. Does not throw when the feature
 * is off, so a signed-in shell can skip the ticket request entirely.
 */
export const getOfficeAutosaveConfigured = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const { officeAutosaveConfigured } = await import("./office-ticket.server");
    return { configured: officeAutosaveConfigured() };
  });

/**
 * Signed-in user -> short-lived ticket for office.crok.us.com/crok/session.
 * The office signer only trusts the uid inside this ticket, so each user can
 * only open (and autosave into) their own office files.
 */
export const getOfficeTicket = createServerFn({ method: "POST" })
  .middleware([appsDataMiddleware])
  .handler(async ({ context }) => {
    const { mintOfficeTicket } = await import("./office-ticket.server");
    return mintOfficeTicket(context.userId);
  });
