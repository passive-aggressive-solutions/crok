import { createFileRoute, Outlet } from "@tanstack/react-router";

/**
 * Layout for /approvals and /approvals/settings.
 * The queue lives in approvals.index. Outlet is what lets settings show.
 */
export const Route = createFileRoute("/approvals")({
  component: ApprovalsLayout,
});

function ApprovalsLayout() {
  return <Outlet />;
}
