import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The Apps launcher page is gone: Spreadsheet, Document, Presentation, PDF,
 * Windows, Software, Company Map and Local AI are their own sidebar rows.
 * An old /apps link or bookmark lands on the spreadsheet editor.
 */
export const Route = createFileRoute("/apps/")({
  beforeLoad: () => {
    throw redirect({ to: "/apps/spreadsheet", replace: true });
  },
});
