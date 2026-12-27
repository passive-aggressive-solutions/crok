import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { ApprovalSettingsDesk } from "@/components/approval-settings-desk";

type Tab = "timesheets" | "expenses" | "purchases" | "contract";
const TABS = ["timesheets", "expenses", "purchases", "contract"] as const;

/** Owner and admin set approval levels. Sign-in is the shell; the server refuses anyone else. */
export const Route = createFileRoute("/approvals/settings")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } =>
    (TABS as readonly string[]).includes(String(search.tab)) ? { tab: search.tab as Tab } : {},
  component: ApprovalSettingsPage,
});

function ApprovalSettingsPage() {
  const { tab } = Route.useSearch();
  return (
    <AppShell>
      <ApprovalSettingsDesk initialTab={tab} />
    </AppShell>
  );
}
