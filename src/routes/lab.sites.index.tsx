import { createFileRoute, notFound } from "@tanstack/react-router";
import { LabSitesPage } from "@/components/lab-sites-page";
import { labSitesAccess } from "@/lib/lab-sites";

/**
 * Hidden gallery of the sample sites. Not in any menu, nav, sitemap or search. Owner only: the server checks the
 * signed-in email. Signed-out callers and signed-in non-owners get the same plain not-found page as an unknown
 * address (no route-specific not-found component, so the root default renders). The site files are served by lab.sites.$.ts.
 */
export const Route = createFileRoute("/lab/sites/")({
  beforeLoad: async () => {
    let allowed = false;
    try {
      ({ allowed } = await labSitesAccess());
    } catch {
      // Signed out (the auth middleware throws Unauthorized) or any other failure: treat as not found.
      allowed = false;
    }
    if (!allowed) throw notFound();
  },
  component: LabSitesPage,
});
