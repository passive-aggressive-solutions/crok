import { createFileRoute, redirect } from "@tanstack/react-router";
import { engineeringPathSearch } from "@/lib/engineering/desk-tabs";

/** Old Engineering pages. Keep, Holds, Purge, Import, Structure, and Title block. */
export const Route = createFileRoute("/engineering/$")({
  beforeLoad: ({ params }) => {
    const splat = typeof params._splat === "string" ? params._splat : "";
    throw redirect({ to: "/engineering", search: engineeringPathSearch(splat), replace: true });
  },
});
