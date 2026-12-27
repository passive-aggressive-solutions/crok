import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old Excel URL. The same editor lives at /apps/spreadsheet (one screen, one number). */
export const Route = createFileRoute("/apps/excel")({
  beforeLoad: () => {
    throw redirect({ to: "/apps/spreadsheet", replace: true });
  },
});
