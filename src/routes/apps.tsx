import { useEffect } from "react";
import { Outlet, createFileRoute } from "@tanstack/react-router";
import { useOfficeWarm } from "@/components/office-warm";
import { preloadOfficeApi } from "@/lib/office";

export const Route = createFileRoute("/apps")({ component: AppsLayout });

function AppsLayout() {
  useOfficeWarm();
  useEffect(() => {
    preloadOfficeApi();
  }, []);
  return <Outlet />;
}
