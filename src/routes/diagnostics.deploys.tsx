import { createFileRoute } from "@tanstack/react-router";
import { DeploysPage } from "@/components/deploys-page";

/** Same gate as /diagnostics: install owner, or an Owner/Admin of that shop. */
export const Route = createFileRoute("/diagnostics/deploys")({
  component: DeploysPage,
});
