import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { MeTabs } from "@/components/me-tabs";
import { MailSettingsPage } from "@/components/mail-settings";

/** S-440 Company mail settings. Admin-only on the server; non-admins get a refusal. */
export const Route = createFileRoute("/me/mail-settings")({ component: Page });

function Page() {
  return (
    <AppShell>
      <MeTabs />
      <MailSettingsPage />
    </AppShell>
  );
}
