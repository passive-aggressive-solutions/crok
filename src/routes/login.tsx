import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, redirect, useRouterState } from "@tanstack/react-router";
import { ReplaceHref } from "@/components/replace-href";
import { authClient, authEnabled } from "@/lib/auth/client";
import { useDemoMode } from "@/lib/demo/runtime";
import { emailAndPasswordEnabled } from "@/lib/auth/email-password";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { AccountButton, AccountFrame } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { PasswordInput } from "@/components/password-input";
import { MAGIC_LINK_TTL_MIN } from "@/lib/demo/demo-core";
import { getResetStatus } from "@/lib/auth/reset";
import { getPasskeyOffer, getSignInOptions } from "@/lib/auth/sign-in-options";
import { SignInButtons } from "@/lib/auth/gates";
import { mfaHref, postSignInDestination } from "@/lib/post-sign-in";
import { MFA_STORE_KEY } from "@/lib/legacy-keys";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";

export const Route = createFileRoute("/login")({
  beforeLoad: ({ context, location }) => {
    if (!context.sessionUser) return;
    throw redirect({
      href: postSignInDestination(location.searchStr),
      replace: true,
      statusCode: 302,
    });
  },
  component: Login,
});

function Login() {
  const search = useRouterState({ select: (s) => s.location.searchStr });
  const { user, isPending } = useCurrentUserState();
  const demo = useDemoMode();
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setWaited(true), 4000);
    return () => window.clearTimeout(t);
  }, []);
  if (isPending && !waited) {
    return (
      <AccountFrame>
        <p className="gate-note">Loading session…</p>
      </AccountFrame>
    );
  }
  if (user) return <ReplaceHref href={postSignInDestination(search)} />;

  return (
    <AccountFrame
      lede={demo ? undefined : "Sign in, then confirm with your passkey or authenticator."}
    >
      {demo ? (
        <DemoSignIn />
      ) : (
        <>
          {emailAndPasswordEnabled ? <ShopSignIn /> : <DisabledNote />}
          <BrokerSignIn />
        </>
      )}
    </AccountFrame>
  );
}

function DemoSignIn() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const params = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  const linkError = params?.get("error");
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await authClient.signIn.magicLink({
      email: email.trim(),
      callbackURL: postSignInDestination(window.location.search),
      errorCallbackURL: "/login",
    });
    setBusy(false);
    if (err) setError(errText(err, "Could not send the link."));
    else setSent(true);
  }
  if (sent) {
    return (
      <p className="gate-note">
        Check <b>{email.trim()}</b> for a sign-in link. It works once and expires in {MAGIC_LINK_TTL_MIN} minutes.
      </p>
    );
  }
  return (
    <form onSubmit={onSubmit} className="gate-form">
      <p className="gate-note">
        CROK demo. Enter your email and we will send a one-time sign-in link. Sample data only; it resets nightly.
      </p>
      {linkError && <p className="gate-error">That link is used or expired. Request a new one.</p>}
      <label className="gate-field" htmlFor="demo-email"><span>Email</span>
        <input id="demo-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {error && <p className="gate-error">{error}</p>}
      <AccountButton type="submit" disabled={busy || !email.trim()}>
        {busy ? "Sending…" : "Email me a sign-in link"}
      </AccountButton>
    </form>
  );
}

function DisabledNote() {
  return <p className="gate-note">Sign-in is disabled.</p>;
}

function BrokerSignIn() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    getSignInOptions().then((o) => setOn(o.broker)).catch(() => setOn(false));
  }, []);
  if (!on) return null;
  return (
    <div className="gate-form">
      <p className="gate-note">Or use the company sign-in broker.</p>
      <SignInButtons />
    </div>
  );
}

function errText(err: unknown, fallback: string) {
  if (!err || typeof err !== "object") return fallback;
  const rec = err as { message?: string; statusText?: string };
  return rec.message || rec.statusText || fallback;
}

function passkeyErrorText(err: unknown): string {
  if (err && typeof err === "object") {
    const name = String((err as { name?: string }).name ?? "");
    if (name === "NotAllowedError" || name === "AbortError") {
      return "Passkey sign-in was canceled. Try again or sign in with your password.";
    }
  }
  return err instanceof Error && err.message ? err.message : "That passkey was not accepted.";
}

async function signInEmail(email: string, password: string, search: string) {
  const { error: err } = await authClient.signIn.email({
    email,
    password,
    callbackURL: mfaHref(search),
  });
  if (err) throw new Error(errText(err, "Email or password is wrong"));
}

async function authPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/auth${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data.message || "That passkey was not accepted.");
  return data;
}

/** Passwordless passkey sign-in: discoverable when email is empty, email-scoped when provided. */
async function signInPasskey(email: string): Promise<void> {
  const cleanEmail = email.trim();
  const begun = await authPost<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }>(
    "/passkey-first/options",
    { email: cleanEmail },
  );
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const response = await startAuthentication({ optionsJSON: begun.options });
  const done = await authPost<{ ok: true; token: string }>("/passkey-first/verify", {
    email: cleanEmail,
    challengeId: begun.challengeId,
    response,
  });
  try {
    sessionStorage.setItem(MFA_STORE_KEY, done.token);
  } catch {
    /* the cookie still carries the pass */
  }
}

function ShopSignIn() {
  // C1: invite-only. New people set a password from an invite link (/set-password), never here.
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetOn, setResetOn] = useState(false);
  const [passkeySupported, setPasskeySupported] = useState(false);
  const [offer, setOffer] = useState({ passkey: false, password: true, backup: false, passkeyFirst: false });
  useEffect(() => {
    // The link only appears when CROK_PASSWORD_RESET is on (off on crok.us.com today).
    getResetStatus().then((s) => setResetOn(s !== "off")).catch(() => setResetOn(false));
    setPasskeySupported(typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined");
  }, []);

  async function onPasskey() {
    setBusy(true);
    setError(null);
    try {
      await signInPasskey(email);
      window.location.href = postSignInDestination(window.location.search);
    } catch (err) {
      setError(passkeyErrorText(err));
      setBusy(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (offer.passkeyFirst && !offer.password) {
      await onPasskey();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const search = window.location.search;
      await signInEmail(email, password, search);
      window.location.href = mfaHref(search);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      setBusy(false);
      // The account may sign in with a passkey (company switch). Refresh the offer so the button shows.
      getPasskeyOffer({ data: { email: email.trim() } }).then((next) => setOffer(next)).catch(() => {});
    }
  }

  return (
    <form className="gate-form" onSubmit={onSubmit} data-testid="shop-sign-in">
      <label className="gate-field" htmlFor="shop-email"><span>Email</span>
        <input
          id="shop-email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => {
            const value = email.trim();
            if (!value) return;
            getPasskeyOffer({ data: { email: value } })
              .then((next) => setOffer(next))
              .catch(() => setOffer({ passkey: false, password: true, backup: false, passkeyFirst: false }));
          }}
          placeholder="you@company"
        />
      </label>
      {offer.passkeyFirst ? (
        <p className="gate-note" data-testid="passkey-first">This account signs in with a passkey. No password needed.</p>
      ) : offer.passkey ? (
        <p className="gate-note" data-testid="passkey-next">After your password, confirm with the passkey on this device.</p>
      ) : null}
      {offer.password ? (
      <PasswordInput
        id="shop-password"
        tone="marketing"
        label="Password"
        autoComplete="current-password"
        required
        minLength={12}
        maxLength={128}
        value={password}
        onChange={setPassword}
        placeholder="12 characters or more"
      />
      ) : null}
      {error ? <p className="gate-error">{error}</p> : null}
      {offer.passkeyFirst ? (
        <AccountButton type="submit" disabled={busy || !authEnabled || !passkeySupported} data-testid="passkey-first-submit">
          {busy ? "Waiting for the passkey…" : "Sign in with a passkey"}
        </AccountButton>
      ) : (
        <>
          <AccountButton type="submit" disabled={busy || !authEnabled}>
            {busy ? "Working…" : "Sign in"}
          </AccountButton>
          {passkeySupported ? (
            <AccountButton
              type="button"
              variant="ghost"
              disabled={busy || !authEnabled}
              onClick={onPasskey}
              data-testid="passkey-signin-button"
            >
              {busy ? "Waiting for the passkey…" : "Sign in with passkey"}
            </AccountButton>
          ) : null}
        </>
      )}
      <p className="gate-note">
        New here? Ask your CROK owner or admin to send you an invite link to set your password.
      </p>
      {resetOn ? (
        <a href="/reset-password" className="gate-link">
          Forgot your password?
        </a>
      ) : null}
    </form>
  );
}
