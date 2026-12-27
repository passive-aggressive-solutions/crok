/** Server wiring for the demo lead owner alert. Called after the confirmation commits. */
import { withInstallScope } from "@/lib/shop-scope";
import { refreshOwners } from "@/lib/owner-store";
import { ownerEmails, SHOP_ORIGINS } from "@/lib/shop";
import { linkBase } from "@/lib/auth/reset-core";
import { sendSystemMail } from "@/lib/system-mail.server.ts";
import { sendDemoLeadAlerts } from "./leads.ts";

/** Never throws: the prospect's confirmation does not depend on the owner's mail. */
export async function alertDemoLeads(origin: string | null): Promise<void> {
  try {
    await refreshOwners();
    await sendDemoLeadAlerts({
      run: (fn) => withInstallScope((tx) => fn((text, params) => tx.query(text, params ?? []))),
      now: new Date(),
      linkBase: linkBase(process.env, origin, SHOP_ORIGINS) ?? "",
      owners: ownerEmails(),
      sendMail: async (to, subject, text) => {
        await sendSystemMail("system", { to, subject, text }, { logTag: "crok-demo-lead" });
      },
    });
  } catch (err) {
    console.error("[crok-demo-lead] alert skipped:", err instanceof Error ? err.message : err);
  }
}
