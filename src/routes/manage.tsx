import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/manage")({ component: ManageRedirect });

function ManageRedirect() {
  return <Navigate to="/desk" />;
}
