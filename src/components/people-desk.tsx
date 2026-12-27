import { useNavigate } from "@tanstack/react-router";
import { DirectoryImport } from "@/components/directory-import";
import { EmployeeRecord } from "@/components/employee-record";
import { OrgChart } from "@/components/org-chart";
import { ShopAccess } from "@/components/shop-access";
import { cn } from "@/lib/cn";
import { peopleSection, type PeopleSection } from "@/lib/people-desk";

const TABS: { id: PeopleSection; label: string }[] = [
  { id: "directory", label: "Roster" },
  { id: "org", label: "Org chart" },
  { id: "record", label: "Record" },
  { id: "import", label: "Import" },
];

/** CROKPIT People: the roster, the org chart, and each person's record, on one screen. */
export function PeopleDesk({
  section,
  importOnly = false,
  orgOnly = false,
}: {
  section: PeopleSection;
  importOnly?: boolean;
  /** Viewer and above, when the rest of CROKPIT stays closed. */
  orgOnly?: boolean;
}) {
  const navigate = useNavigate();
  const requested = orgOnly ? "org" : peopleSection(section);
  const current = importOnly && requested === "record" ? "directory" : requested;
  const tabs = orgOnly ? TABS.filter((tab) => tab.id === "org") : importOnly ? TABS.filter((tab) => tab.id !== "record") : TABS;
  function pick(next: PeopleSection) {
    void navigate({
      to: "/desk",
      search: next === "directory" ? {} : { section: next },
      replace: true,
    });
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="people-desk">
      <div role="tablist" aria-label="People" className="flex shrink-0 gap-1 border-b border-border">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`people-tab-${tab.id}`}
            aria-selected={current === tab.id}
            aria-controls={`people-panel-${tab.id}`}
            data-testid={`people-tab-${tab.id}`}
            className={cn(
              "min-h-11 px-3 text-sm",
              current === tab.id ? "border-b-2 border-primary font-medium text-fg" : "text-muted",
            )}
            onClick={() => pick(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`people-panel-${current}`}
        aria-labelledby={`people-tab-${current}`}
        className={cn(
          "min-h-0 flex-1",
          current === "record" || current === "org" ? "flex flex-col overflow-hidden" : "overflow-y-auto",
        )}
      >
        {current === "org" ? (
          <OrgChart />
        ) : current === "record" ? (
          <EmployeeRecord />
        ) : current === "import" ? (
          <DirectoryImport />
        ) : (
          <ShopAccess hideTitle />
        )}
      </div>
    </div>
  );
}
