/**
 * Delivers demo sign-in links. The ONLY mail the demo sends. Goes through core system mail,
 * channel "demo": DEMO_MAIL_TRANSPORT=smtp uses DEMO_SMTP_* (Brevo preset by default);
 * anything else logs the link to the server log for testing. Same behaviour as before.
 */
import { sendSystemMail } from "@/lib/system-mail.server";
import { MAGIC_LINK_TTL_MIN } from "./demo-core.ts";

export async function sendDemoLink(to: string, url: string): Promise<void> {
  await sendSystemMail(
    "demo",
    {
      to,
      subject: "Your CROK demo sign-in link",
      text:
        `Open this link to sign in to the CROK demo. It works once and expires in ${MAGIC_LINK_TTL_MIN} minutes.\n\n${url}\n\n` +
        "The demo uses made-up sample data and resets every night. If you did not ask for this, ignore it.",
    },
    { logTag: "crok-demo" },
  );
}
