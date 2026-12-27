import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AccountButton, AccountFrame } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { PasswordConfirm } from "@/components/password-input";
import { passwordMismatch } from "@/lib/auth/password-match";
import { confirmReset, getResetStatus, requestReset } from "@/lib/auth/reset";

type Search = { token?: string };

/** Public by necessity (you can't sign in yet). Shows no account data; the token is the only key. */
export const Route = createFileRoute("/reset-password")({
  validateSearch: (raw: Record<string, unknown>): Search => (typeof raw.token === "string" ? { token: raw.token.slice(0, 128) } : {}),
  component: ResetPage,
});

function Shell({ children }: { children: React.ReactNode }) {
  return <AccountFrame title="Reset password">{children}</AccountFrame>;
}

function ResetPage() {
  const { token } = Route.useSearch();
  const [status, setStatus] = useState<"on" | "no-mail" | "off" | null>(null);
  useEffect(() => {
    getResetStatus().then(setStatus).catch(() => setStatus("off"));
  }, []);
  if (!status) return <Shell><p className="gate-note">Loading…</p></Shell>;
  if (status !== "on" && !token) {
    return (
      <Shell>
        <p className="gate-note">Password reset by email isn't available here. Contact your CROK admin to reset your password.</p>
        <a className="gate-link" href="/login">Back to sign in</a>
      </Shell>
    );
  }
  return <Shell>{token ? <ChooseNew token={token} /> : <AskForLink />}</Shell>;
}

function AskForLink() {
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await requestReset({ data: { email } }).catch(() => ({ message: "Something went wrong. Try again." }));
    setMsg(r.message);
    setBusy(false);
  }
  return (
    <form className="gate-form" onSubmit={submit}>
      <label className="gate-field" htmlFor="reset-email"><span>Email</span>
        <input id="reset-email" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <AccountButton type="submit" disabled={busy}>{busy ? "Sending…" : "Email me a reset link"}</AccountButton>
      {msg && <p className="gate-note" role="status">{msg}</p>}
      <a className="gate-link" href="/login">Back to sign in</a>
    </form>
  );
}

function ChooseNew({ token }: { token: string }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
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
    const r = await confirmReset({ data: { token, password: pw, confirmPassword: pw2 } }).catch(() => ({ ok: false as const, error: "Something went wrong. Try again." }));
    if (r.ok) setDone(true);
    else setErr(r.error);
    setBusy(false);
  }
  if (done) {
    return (
      <>
        <p className="gate-note">Your password is changed and every device was signed out. Sign in with the new password, then use your authenticator.</p>
        <a className="gate-link" href="/login">Sign in</a>
      </>
    );
  }
  return (
    <form className="gate-form" onSubmit={submit}>
      <PasswordConfirm
        id="new-pw"
        tone="marketing"
        passwordLabel="New password"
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
      <AccountButton type="submit" disabled={busy || (attempted && Boolean(mismatch))}>{busy ? "Saving…" : "Set new password"}</AccountButton>
    </form>
  );
}
