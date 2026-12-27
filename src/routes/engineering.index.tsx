import { createFileRoute, getRouteApi, useRouterState } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { EngineeringDesk } from "@/components/engineering-desk";
import { vaultLibraryBackState, vaultLocationKey } from "@/lib/engineering/vault-library-nav";

const parent = getRouteApi("/engineering");

export const Route = createFileRoute("/engineering/")({ component: EngineeringPage });

function EngineeringPage() {
  const search = parent.useSearch();
  const navigate = parent.useNavigate();
  const locationKey = useRouterState({
    select: (state) => vaultLocationKey(state.location.state, (state.location as { key?: unknown }).key),
  });
  // The library list fills the viewport. A file, Compare, and Settings keep the document scroll.
  const libraryList = (search.tab == null || search.tab === "library") && search.file == null;
  return (
    <AppShell fill={libraryList}>
      <EngineeringDesk
        search={search}
        locationKey={locationKey}
        onSearch={(next, mode) =>
          void navigate({
            search: next,
            replace: mode !== "push",
            resetScroll: false,
            ...(mode === "push" ? { state: vaultLibraryBackState() } : {}),
          })
        }
      />
    </AppShell>
  );
}
