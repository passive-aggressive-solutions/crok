import { createFileRoute, redirect, useRouterState } from "@tanstack/react-router";
import { CrokXLanding } from "@/components/crok-x-landing";
import "@/components/marketing-home.css";
import { postSignInDestination } from "@/lib/post-sign-in";

/**
 * Signed-out visitors see the public marketing page.
 * A signed-in session is sent to /me, unless next / return-to names another page.
 */
export const Route = createFileRoute("/")({
  beforeLoad: ({ context, location }) => {
    if (!context.sessionUser) return;
    throw redirect({
      href: postSignInDestination(location.searchStr),
      replace: true,
      statusCode: 302,
    });
  },
  head: () => ({
    meta: [
      { title: "CROK — Company Repository of Knowledge" },
      {
        name: "description",
        content:
          "CROK is the shop desk for estimates, jobs, time, expense, labor, and purchasing. Self-hosted, browser only, sign-in required.",
      },
    ],
  }),
  component: PublicHome,
});

function PublicHome() {
  const search = useRouterState({ select: (s) => s.location.searchStr });
  return <CrokXLanding search={search} />;
}
