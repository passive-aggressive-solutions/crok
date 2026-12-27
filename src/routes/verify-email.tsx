import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AccountFrame } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { confirmVerify } from "@/lib/auth/reset";

type Search = { token?: string };

/** Confirms an email from a single-use link. Shows nothing about the account. */
export const Route = createFileRoute("/verify-email")({
  validateSearch: (raw: Record<string, unknown>): Search => (typeof raw.token === "string" ? { token: raw.token.slice(0, 128) } : {}),
  component: VerifyPage,
});

function VerifyPage() {
  const { token } = Route.useSearch();
  const [state, setState] = useState<"wait" | "ok" | "bad">("wait");
  useEffect(() => {
    if (!token) return setState("bad");
    confirmVerify({ data: { token } }).then((r) => setState(r.ok ? "ok" : "bad")).catch(() => setState("bad"));
  }, [token]);
  return (
    <AccountFrame title="Confirm email">
      <p className="gate-note">
        {state === "wait" ? "Checking…" : state === "ok" ? "Your email is confirmed." : "That link has expired or was already used."}
      </p>
      <a className="gate-link" href="/login">Go to CROK</a>
    </AccountFrame>
  );
}
