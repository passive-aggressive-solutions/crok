import { createFileRoute, Outlet } from "@tanstack/react-router";
import { engineeringSearch, type EngineeringSearch } from "@/lib/engineering/desk-tabs";

/** Layout for /engineering. The desk is the index. Old subpaths redirect. */
export const Route = createFileRoute("/engineering")({
  validateSearch: (raw: Record<string, unknown>): EngineeringSearch => engineeringSearch(raw),
  component: EngineeringLayout,
});

function EngineeringLayout() {
  return <Outlet />;
}
