import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { HardwareGuide } from "@/components/hardware-guide";
import "@/components/marketing-home.css";
import "@/components/hardware-guide.css";

/**
 * Public marketing page for hardware planning.
 * Signed-out visitors can read it, the same way they can read the landing page.
 * It does not mount the desk, and it does not read shop data.
 */
export const Route = createFileRoute("/hardware")({
  head: () => ({
    meta: [
      { title: "CROK hardware requirements" },
      {
        name: "description",
        content:
          "A planning guide for sizing CROK hardware, from a one-person shop to a multi-site business. CROK is self-hosted and open source, with no subscription lock-in.",
      },
    ],
  }),
  component: HardwarePage,
});

function HardwarePage() {
  const search = useRouterState({ select: (s) => s.location.searchStr });
  return <HardwareGuide search={search} />;
}
