import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AccountButton, AccountFrame } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { PasswordConfirm } from "@/components/password-input";
import { authClient } from "@/lib/auth/client";
import { passwordMismatch } from "@/lib/auth/password-match";
import { acceptInviteLink, checkInviteLink } from "@/lib/auth/invite";

type Search = { token?: string };

/**
 * Invite-only first password (security audit C1). Public by necessity: the single-use invite
 * token is the only key and the page shows nothing but the email the invite was sent to.
 */
export const Route = createFileRoute("/set-password")({
  validateSearch: (raw: Record<string, unknown>): Search => (typeof raw.token === "string" ? { token: raw.token.slice(0, 128) } : {}),
  component: SetPasswordPage,
});

function SetPasswordPage() {
  const { token } = Route.useSearch();
  const [state, setState] = useState<{ email: string } | { error: string } | null>(null);
  useEffect(() => {
    if (!token) return setState({ error: "This page needs the invite link from your CROK owner or admin." });
    checkInviteLink({ data: { token } })
      .then((r) => setState(r.ok ? { email: r.email } : { error: r.error }))
      .catch(() => setState({ error: "Something went wrong. Try again." }));
  }, [token]);
  return (
    <AccountFrame title="Set your password">
      {!state ? (
        <p className="gate-note">Checking your invite…</p>
      ) : "error" in state ? (
        <>
          <p className="gate-note">{state.error}</p>
          <a className="gate-link" href="/login">Back to sign in</a>
        </>
      ) : (
        <Choose token={token!} email={state.email} />
      )}
    </AccountFrame>
  );
}

function Choose({ token, email }: { token: string; email: string }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = passwordMismatch(pw, pw2);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAttempted(true);
    if (mismatch) {
      setErr("");
      return;
    }
    if (!e.currentTarget.reportValidity()) return;
    setBusy(true);
    setErr("");
    const r = await acceptInviteLink({ data: { token, email, password: pw, confirmPassword: pw2 } }).catch(() => ({ ok: false as const, error: "Something went wrong. Try again." }));
    if (!r.ok) {
      setErr(r.error);
      setBusy(false);
      return;
    }
    // Straight on to the authenticator setup, which is required.
    const { error } = await authClient.signIn.email({ email: r.email, password: pw, callbackURL: "/mfa" });
    window.location.href = error ? "/login" : "/mfa";
  }
  return (
    <form className="gate-form" onSubmit={submit}>
      <p className="gate-note">For <strong>{email}</strong>. After this you'll set up an authenticator app.</p>
      <PasswordConfirm
        id="inv-pw"
        tone="marketing"
        password={pw}
        confirm={pw2}
        onPassword={setPw}
        onConfirm={setPw2}
        required
        minLength={12}
        maxLength={128}
        placeholder="12 characters or more"
        attempted={attempted}
        disabled={busy}
      />
      {err && <p className="gate-error">{err}</p>}
      <AccountButton type="submit" disabled={busy || (attempted && Boolean(mismatch))}>{busy ? "Saving…" : "Set password"}</AccountButton>
    </form>
  );
}
