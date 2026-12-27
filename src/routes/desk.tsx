import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Lock } from "lucide-react";
import { RemovePeople } from "@/components/remove-people";
import { CROKPIT_LOCKED_MESSAGE } from "@/lib/crokpit-core";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { ChangeLog } from "@/components/change-log";
import { CompanySettings } from "@/components/company-settings";
import { PeopleDesk } from "@/components/people-desk";
import { PidCockpit } from "@/components/pid-cockpit";
import { ShopMfa } from "@/components/shop-mfa";
import { CompanyModulesPane } from "@/components/company-modules-pane";
import { ShopRoles } from "@/components/shop-roles";
import { ShowcaseLinksPane } from "@/components/showcase-links-pane";
import { myAccess } from "@/lib/access";
import { isItAdminRole } from "@/lib/storage-volume-jobs-core";
import { canReadOrgChart } from "@/lib/org-chart-core";
import { deskSearch, legacyEmployeesPane, peopleSection, type DeskSearch } from "@/lib/people-desk";

const WORK_PANES = ["roles", "modules", "pid", "lock", "log", "settings", "showcase"] as const;
type WorkPane = (typeof WORK_PANES)[number];

export const Route = createFileRoute("/desk")({
  validateSearch: (raw: Record<string, unknown>): DeskSearch => deskSearch(raw),
  beforeLoad: ({ search }) => {
    if (legacyEmployeesPane(search.pane)) {
      throw redirect({ to: "/desk", search: { section: "record" }, replace: true });
    }
  },
  component: Desk,
});

function Desk() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const pane: WorkPane | "people" =
    search.pane && search.pane !== "employees" ? (search.pane as WorkPane) : "people";
  const section = search.section === "import"
    ? "import"
    : search.pane === "employees" || search.section === "record"
      ? "record"
      : peopleSection(search.section);
  useAssistantPage({
    next: pane === "people" ? "people" : pane === "roles" ? "role" : null,
  });
  const accessQ = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  const ownerHere = Boolean(accessQ.data?.canEnterCrokpit);
  const itBadges = isItAdminRole({ role: accessQ.data?.role });
  const role = String(accessQ.data?.role ?? "").trim().toLowerCase();
  const directoryAdmin = role === "admin" || role === "owner" || Boolean(accessQ.data?.isOwner);
  const importOnly = !ownerHere && directoryAdmin;
  const chartReader = accessQ.data
    ? canReadOrgChart({
        role: accessQ.data.role,
        isOwner: accessQ.data.isOwner,
        isDeveloper: accessQ.data.isDeveloper,
        employeeId: accessQ.data.employeeId,
      })
    : false;
  const orgOnly = pane === "people" && chartReader && !ownerHere && !importOnly;
  const allowed = ownerHere || (itBadges && pane === "modules") || (importOnly && pane === "people") || orgOnly;
  useEffect(() => {
    if (!orgOnly || section === "org") return;
    void navigate({ to: "/desk", search: { section: "org" }, replace: true });
  }, [orgOnly, section, navigate]);

  if (accessQ.isPending) {
    return (
      <AppShell>
        <p className="text-sm text-muted">Loading…</p>
      </AppShell>
    );
  }
  if (!allowed) return <CrokpitLocked />;

  return (
    <AppShell fill={pane === "settings" || pane === "modules" || pane === "people"}>
      {pane === "people" ? (
        <PeopleDesk
          section={orgOnly ? "org" : importOnly && section === "record" ? "directory" : section}
          importOnly={importOnly}
          orgOnly={orgOnly}
        />
      ) : null}
      {pane === "roles" ? <ShopRoles hideTitle /> : null}
      {pane === "modules" && ownerHere ? <CompanyModulesPane /> : null}
      {pane === "modules" && !ownerHere && itBadges ? <CompanyModulesPane badgesOnly /> : null}
      {pane === "lock" ? (
        <>
          <p className="mb-4 max-w-2xl text-sm text-muted">
            The authenticator list also lives under{" "}
            <Link to="/diagnostics" className="text-primary underline">
              Diagnostics → Authenticated Users
            </Link>
            . Reset and Remove people stay here.
          </p>
          <ShopMfa hideTitle />
          <RemovePeople />
        </>
      ) : null}
      {pane === "log" ? <ChangeLog /> : null}
      {pane === "pid" ? <PidCockpit /> : null}
      {pane === "settings" ? <CompanySettings /> : null}
      {pane === "showcase" ? (
        accessQ.data?.isShowcase ? (
          <p className="text-sm text-muted">Showcase link management is restricted to the software owner.</p>
        ) : (
          <ShowcaseLinksPane />
        )
      ) : null}
    </AppShell>
  );
}

/** Shown to everyone but the owner. No CROKPIT data is requested; the server refuses it anyway. */
function CrokpitLocked() {
  return (
    <AppShell>
      <section
        data-testid="crokpit-locked"
        className="mx-auto mt-16 flex max-w-md flex-col items-center gap-3 rounded-md border border-border bg-raised px-6 py-10 text-center"
      >
        <Lock aria-hidden className="size-8 text-muted" />
        <h1 className="text-lg font-semibold text-fg">{CROKPIT_LOCKED_MESSAGE}</h1>
        <p className="text-sm text-muted">Only the company owner can open CROKPIT. Your other modules work as usual.</p>
      </section>
    </AppShell>
  );
}
