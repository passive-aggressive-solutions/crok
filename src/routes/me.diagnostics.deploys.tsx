import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old My Settings link for Deploys. */
export const Route = createFileRoute("/me/diagnostics/deploys")({
  beforeLoad: () => {
    throw redirect({ to: "/diagnostics/deploys", replace: true });
  },
});
