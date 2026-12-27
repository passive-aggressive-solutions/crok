/**
 * Installer phase 4: one-time setup interview. Public by necessity — the token from
 * `crok setup interview` is the only key. Shows no account data beyond what the wizard collects.
 */
import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AccountButton, AccountFrame } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { PasswordConfirm, PasswordInput } from "@/components/password-input";
import { passwordMismatch } from "@/lib/auth/password-match";
import { SMTP_PRESETS, type SmtpPreset } from "@/lib/system-mail-core";
import {
  finishSetupInterview,
  getSetupInterview,
  submitSetupCompany,
  submitSetupMail,
  submitSetupOwner,
  testSetupMail,
} from "@/lib/setup-interview";
import type { SetupProgress, SetupStep } from "@/lib/setup-interview-core";

type Search = { token?: string };

export const Route = createFileRoute("/setup")({
  validateSearch: (raw: Record<string, unknown>): Search =>
    typeof raw.token === "string" ? { token: raw.token.slice(0, 128) } : {},
  component: SetupPage,
});

function SetupPage() {
  const { token } = Route.useSearch();
  const [state, setState] = useState<
    | { loading: true }
    | { error: string }
    | { step: SetupStep; progress: SetupProgress }
  >({ loading: true });

  function reload() {
    if (!token) {
      setState({
        error:
          "This page needs the setup link from the server. On the box run: sudo crok setup interview",
      });
      return;
    }
    getSetupInterview({ data: { token } })
      .then((r) => {
        if (!r.ok) setState({ error: r.error });
        else setState({ step: r.step, progress: r.progress });
      })
      .catch(() => setState({ error: "Something went wrong. Try again." }));
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <AccountFrame title="Set up CROK" wide>
      {"loading" in state ? (
        <p className="gate-note">Checking your setup link…</p>
      ) : "error" in state ? (
        <>
          <p className="gate-note">{state.error}</p>
          <a className="gate-link" href="/login">
            Back to sign in
          </a>
        </>
      ) : state.step === "done" && state.progress.complete ? (
        <Done email={state.progress.ownerEmail} />
      ) : state.step === "done" ? (
        <Finish token={token!} email={state.progress.ownerEmail} onDone={reload} />
      ) : state.step === "owner" ? (
        <OwnerStep token={token!} onDone={reload} />
      ) : state.step === "passkey" ? (
        <OwnerPasskeyStep token={token!} email={state.progress.ownerEmail} onDone={reload} />
      ) : state.step === "company" ? (
        <CompanyStep token={token!} initial={state.progress.companyName} onDone={reload} />
      ) : (
        <MailStep token={token!} ownerEmail={state.progress.ownerEmail} onDone={reload} />
      )}
    </AccountFrame>
  );
}

function OwnerStep({ token, onDone }: { token: string; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [usePasskey, setUsePasskey] = useState(false);
  const [canPasskey, setCanPasskey] = useState(false);
  useEffect(() => {
    // A passkey needs https, or this computer's localhost.
    setCanPasskey(typeof window !== "undefined" && window.isSecureContext && "PublicKeyCredential" in window);
  }, []);
  const mismatch = usePasskey ? null : passwordMismatch(pw, pw2);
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
    const r = await submitSetupOwner({
      data: usePasskey
        ? { token, email, name, password: "", confirmPassword: "", passwordless: true }
        : { token, email, name, password: pw, confirmPassword: pw2 },
    }).catch(() => ({
      ok: false as const,
      error: "Something went wrong. Try again.",
    }));
    if (!r.ok) {
      setErr(r.error);
      setBusy(false);
      return;
    }
    onDone();
  }
  return (
    <form className="gate-form" onSubmit={submit} data-testid="setup-owner">
      <p className="gate-note">Step 1 of 3 — owner account. You'll set up an authenticator after this.</p>
      <label className="gate-field" htmlFor="su-email"><span>Owner email</span>
        <input id="su-email" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="gate-field" htmlFor="su-name"><span>Your name</span>
        <input id="su-name" type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" />
      </label>
      {canPasskey ? (
        <label className="flex items-center gap-2 text-sm" htmlFor="su-passkey">
          <input id="su-passkey" type="checkbox" checked={usePasskey} disabled={busy} onChange={(e) => setUsePasskey(e.target.checked)} />
          <span>Use a passkey instead of a password</span>
        </label>
      ) : null}
      {usePasskey ? (
        <p className="gate-note" data-testid="setup-owner-passwordless">No password is stored. The next step saves a passkey on this device.</p>
      ) : (
      <PasswordConfirm
        id="su-pw"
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
      )}
      {err && <p className="gate-error">{err}</p>}
      <AccountButton type="submit" disabled={busy || (attempted && Boolean(mismatch))}>{busy ? "Saving…" : "Continue"}</AccountButton>
    </form>
  );
}

/** Passwordless owner: save the owner passkey before setup goes on. SMS is not offered. */
function OwnerPasskeyStep({ token, email, onDone }: { token: string; email: string; onDone: () => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function enroll() {
    setBusy(true);
    setErr("");
    try {
      const blank = { token, email: "", name: "", password: "", confirmPassword: "" };
      const begun = await submitSetupOwner({ data: { ...blank, passkey: { step: "begin" } } });
      if (!begun.ok) throw new Error(begun.error);
      if (!("challengeId" in begun)) throw new Error("The passkey was not started.");
      const { startRegistration } = await import("@simplewebauthn/browser");
      const response = await startRegistration({ optionsJSON: JSON.parse(begun.options) });
      const done = await submitSetupOwner({
        data: { ...blank, passkey: { step: "finish", challengeId: begun.challengeId, response } },
      });
      if (!done.ok) throw new Error(done.error);
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The passkey was not saved.");
      setBusy(false);
    }
  }
  return (
    <div className="gate-form" data-testid="setup-owner-passkey">
      <p className="gate-note">
        Step 1 of 3 — owner passkey{email ? <> for <b>{email}</b></> : null}. This account has no password, so the passkey is how
        it signs in. Add a second passkey later in My settings as a backup.
      </p>
      {err && <p className="gate-error">{err}</p>}
      <AccountButton type="button" disabled={busy} onClick={() => void enroll()}>
        {busy ? "Waiting for the passkey…" : "Save a passkey on this device"}
      </AccountButton>
    </div>
  );
}

function CompanyStep({ token, initial, onDone }: { token: string; initial: string; onDone: () => void }) {
  const [companyName, setCompanyName] = useState(initial);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const r = await submitSetupCompany({ data: { token, companyName } }).catch(() => ({
      ok: false as const,
      error: "Something went wrong. Try again.",
    }));
    if (!r.ok) {
      setErr(r.error);
      setBusy(false);
      return;
    }
    onDone();
  }
  return (
    <form className="gate-form" onSubmit={submit} data-testid="setup-company">
      <p className="gate-note">Step 2 of 3 — company name.</p>
      <label className="gate-field" htmlFor="su-co"><span>Company name</span>
        <input id="su-co" required maxLength={120} value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Acme Controls" />
      </label>
      {err && <p className="gate-error">{err}</p>}
      <AccountButton type="submit" disabled={busy}>{busy ? "Saving…" : "Continue"}</AccountButton>
    </form>
  );
}

function MailStep({ token, ownerEmail, onDone }: { token: string; ownerEmail: string; onDone: () => void }) {
  const [preset, setPreset] = useState<SmtpPreset>("brevo");
  const [host, setHost] = useState<string>(SMTP_PRESETS.brevo.host);
  const [port, setPort] = useState<number>(SMTP_PRESETS.brevo.port);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fromAddress, setFromAddress] = useState("");
  const [testTo, setTestTo] = useState(ownerEmail);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  function applyPreset(p: SmtpPreset) {
    setPreset(p);
    const def = SMTP_PRESETS[p];
    if (def.host) setHost(def.host);
    if (def.port) setPort(def.port);
  }

  async function save(skip: boolean) {
    setBusy(true);
    setErr("");
    setMsg("");
    const r = await submitSetupMail({
      data: skip
        ? { token, skip: true }
        : { token, preset, host, port, username, password, fromAddress },
    }).catch(() => ({ ok: false as const, error: "Something went wrong. Try again." }));
    if (!r.ok) {
      setErr(r.error);
      setBusy(false);
      return;
    }
    onDone();
  }

  async function test() {
    setBusy(true);
    setErr("");
    setMsg("");
    // Save first so the test uses the form values.
    const saved = await submitSetupMail({
      data: { token, preset, host, port, username, password, fromAddress },
    }).catch(() => ({ ok: false as const, error: "Could not save mail settings." }));
    if (!saved.ok) {
      setErr(saved.error);
      setBusy(false);
      return;
    }
    const r = await testSetupMail({ data: { token, to: testTo } }).catch(() => ({
      ok: false,
      message: "Test failed.",
    }));
    setMsg(r.message);
    if (!r.ok) setErr(r.message);
    setBusy(false);
  }

  return (
    <div className="gate-form" data-testid="setup-mail">
      <p className="gate-note">
        Step 3 of 3 — system mail (password resets, invites). You can skip and set it later in Settings.
      </p>
      <label className="gate-field" htmlFor="su-preset"><span>Provider</span>
        <select id="su-preset" value={preset} onChange={(e) => applyPreset(e.target.value as SmtpPreset)}>
          {(Object.keys(SMTP_PRESETS) as SmtpPreset[]).map((k) => (
            <option key={k} value={k}>{SMTP_PRESETS[k].label}</option>
          ))}
        </select>
      </label>
      <label className="gate-field" htmlFor="su-host"><span>SMTP host</span>
        <input id="su-host" value={host} onChange={(e) => setHost(e.target.value)} />
      </label>
      <label className="gate-field" htmlFor="su-port"><span>Port</span>
        <input id="su-port" type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 587)} />
      </label>
      <label className="gate-field" htmlFor="su-user"><span>Username</span>
        <input id="su-user" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
      </label>
      <PasswordInput
        id="su-pass"
        tone="marketing"
        label="Password / API key"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        maxLength={256}
      />
      <label className="gate-field" htmlFor="su-from"><span>From address</span>
        <input id="su-from" value={fromAddress} onChange={(e) => setFromAddress(e.target.value)} placeholder="CROK <no-reply@example.com>" />
      </label>
      <label className="gate-field" htmlFor="su-test"><span>Send a test to</span>
        <input id="su-test" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
      </label>
      {err && <p className="gate-error">{err}</p>}
      {msg && !err && <p className="gate-note">{msg}</p>}
      <div className="gate-actions">
        <AccountButton type="button" disabled={busy} onClick={() => test()}>{busy ? "Working…" : "Save & test"}</AccountButton>
        <AccountButton type="button" disabled={busy} onClick={() => save(false)}>Save & continue</AccountButton>
        <AccountButton type="button" variant="ghost" disabled={busy} onClick={() => save(true)}>Skip for now</AccountButton>
      </div>
    </div>
  );
}

function Finish({ token, email, onDone }: { token: string; email: string; onDone: () => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    setErr("");
    const r = await finishSetupInterview({ data: { token } }).catch(() => ({
      ok: false as const,
      error: "Something went wrong. Try again.",
    }));
    if (!r.ok) {
      setErr(r.error);
      setBusy(false);
      return;
    }
    onDone();
  }
  return (
    <div className="gate-form" data-testid="setup-finish">
      <p className="gate-note">Ready. Finish setup, then sign in as <strong>{email || "the owner"}</strong> and enrol your authenticator.</p>
      {err && <p className="gate-error">{err}</p>}
      <AccountButton type="button" disabled={busy} onClick={go}>{busy ? "Finishing…" : "Finish setup"}</AccountButton>
    </div>
  );
}

function Done({ email }: { email: string }) {
  return (
    <div className="gate-form" data-testid="setup-done">
      <p className="gate-note">
        Setup is complete{email ? ` for ${email}` : ""}. Sign in, then set up your authenticator app.
      </p>
      <a className="gate-link" href="/login">Go to sign in</a>
      <p className="gate-note">
        Already signed in? Open <a className="gate-link" href="/mfa">/mfa</a> to enrol the authenticator.
      </p>
    </div>
  );
}

