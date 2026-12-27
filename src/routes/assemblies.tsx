import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/assemblies")({
  beforeLoad: () => {
    throw redirect({ to: "/material" });
  },
});
