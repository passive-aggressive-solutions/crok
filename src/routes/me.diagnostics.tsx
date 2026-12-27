import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old My Settings link. Diagnostics is a rail item now. */
export const Route = createFileRoute("/me/diagnostics")({
  beforeLoad: () => {
    throw redirect({ to: "/diagnostics", replace: true });
  },
});
