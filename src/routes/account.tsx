import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { AccountBooks, BOOK_TABS, type BookTab } from "@/components/account-books";

type Search = { tab?: BookTab };

/** Account: the shop's books. Double-entry ledger, job cost with receipts, overhead, AP and AR. */
export const Route = createFileRoute("/account")({
  validateSearch: (raw: Record<string, unknown>): Search =>
    BOOK_TABS.includes(raw.tab as BookTab) && raw.tab !== "overview" ? { tab: raw.tab as BookTab } : {},
  component: AccountPage,
});

function AccountPage() {
  useAssistantPage({});
  const { tab = "overview" } = Route.useSearch();
  const navigate = useNavigate({ from: "/account" });
  return (
    <AppShell>
      <AccountBooks tab={tab} onTab={(t) => void navigate({ search: t === "overview" ? {} : { tab: t } })} />
    </AppShell>
  );
}
