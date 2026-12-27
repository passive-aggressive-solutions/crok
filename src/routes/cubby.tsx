import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old My Files URL (S-420 moved under ME). Kept so links and bookmarks still land. */
export const Route = createFileRoute("/cubby")({
  beforeLoad: () => {
    throw redirect({ to: "/me/files", replace: true });
  },
});
