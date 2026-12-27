import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { CrmDesk, CRM_VIEWS, type CrmSearch, type CrmView } from "@/components/crm-desk";

/** CRM: accounts, contacts and the bid pipeline before an estimate becomes a job. */
export const Route = createFileRoute("/crm")({
  validateSearch: (raw: Record<string, unknown>): CrmSearch => {
    const out: CrmSearch = {};
    if (CRM_VIEWS.includes(raw.view as CrmView) && raw.view !== "pipeline") out.view = raw.view as CrmView;
    const uuid = /^[0-9a-f-]{36}$/i;
    if (typeof raw.opp === "string" && uuid.test(raw.opp)) out.opp = raw.opp;
    else if (typeof raw.account === "string" && uuid.test(raw.account)) out.account = raw.account;
    return out;
  },
  component: CrmPage,
});

function CrmPage() {
  const search = Route.useSearch();
  return (
    <AppShell>
      <CrmDesk search={search} />
    </AppShell>
  );
}
