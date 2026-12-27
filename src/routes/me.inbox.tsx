import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { MeTabs } from "@/components/me-tabs";
import { MyInbox } from "@/components/my-inbox";

/** S-430 Inbox, under ME. Off until MAIL_ENABLED is set on the server. */
export const Route = createFileRoute("/me/inbox")({ component: MyInboxPage });

function MyInboxPage() {
  return (
    <AppShell>
      <MeTabs />
      <MyInbox />
    </AppShell>
  );
}
