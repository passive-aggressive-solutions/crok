import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old Word URL. The same editor lives at /apps/document (one screen, one number). */
export const Route = createFileRoute("/apps/word")({
  beforeLoad: () => {
    throw redirect({ to: "/apps/document", replace: true });
  },
});
