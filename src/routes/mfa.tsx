import { useState, type FormEvent } from "react";
import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { ReplaceHref } from "@/components/replace-href";
import { useMutation, useQuery } from "@tanstack/react-query";
import { authClient } from "@/lib/auth/client";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { revokedSessionGoesToSignIn } from "@/lib/auth/session-live";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { AccountButton, AccountFrame } from "@/components/account-frame";
import "@/components/gate-chrome.css";
import { MfaMethodsPanel } from "@/components/mfa-methods-panel";
import {
  acceptMfaEmailLink,
  mfaBeginEnroll,
  mfaBeginPasskey,
  mfaBeginPasskeyEnroll,
  mfaConfirmEnroll,
  mfaFinishPasskey,
  mfaFinishPasskeyEnroll,
  mfaStatus,
  mfaVerify,
} from "@/lib/mfa";
import { MFA_STORE_KEY, readStored } from "@/lib/legacy-keys";
import { postSignInDestination, signInHref } from "@/lib/post-sign-in";

export const Route = createFileRoute("/mfa")({
  component: MfaPage,
});

function remember(token: string) {
  sessionStorage.setItem(MFA_STORE_KEY, token);
}

function storedToken() {
  try {
    return readStored(sessionStorage, MFA_STORE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

const LINK_KEY = "crok_mfa_link";

function linkFromSearch(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const fromQuery = params.get("link")?.trim() || "";
  if (fromQuery) return fromQuery;
  try {
    return sessionStorage.getItem(LINK_KEY)?.trim() || "";
  } catch {
    return "";
  }
}

function MfaPage() {
  const search = useRouterState({ select: (s) => s.location.searchStr });
  const dest = postSignInDestination(search);
  const link = linkFromSearch(search);
  const { user, isPending } = useCurrentUserState();
  const statusQ = useQuery({
    queryKey: ["mfa", storedToken()],
    queryFn: () => mfaStatus({ data: { token: storedToken() } }),
    enabled: Boolean(user) && !user?.isDevFallback,
  });

  if (isPending) {
    return (
      <Gate>
        <p className="gate-note">Loading session…</p>
      </Gate>
    );
  }
  if (!user) {
    if (link) {
      try {
        sessionStorage.setItem(LINK_KEY, link);
      } catch {
        /* the link stays in this tab's address until sign-in */
      }
    }
    return <SignInAgain search={search} />;
  }
  if (statusQ.isError && revokedSessionGoesToSignIn(statusQ.error instanceof Error ? statusQ.error.message : "")) {
    void authClient.getSession();
    return <SignInAgain search={search} />;
  }
  if (user.isDevFallback) return <ReplaceHref href={dest} />;
  if (link) return <EmailLink token={link} />;
  if (!statusQ.data) {
    return (
      <Gate>
        <p className={statusQ.isError ? "gate-error" : "gate-note"}>
          {statusQ.isError ? "The shop lock could not be checked. Reload this page." : "Checking the shop lock…"}
        </p>
      </Gate>
    );
  }
  const second = statusQ.data.second;
  if (second === "enroll") {
    return (
      <Gate mode="passkey">
        <PasskeyEnroll onPassed={() => void statusQ.refetch()} />
      </Gate>
    );
  }
  if (statusQ.data.verified && statusQ.data.offerOpen && second === "authenticator") {
    return (
      <Gate>
        <MfaMethodsPanel mode="offer" onDone={() => { window.location.href = dest; }} />
      </Gate>
    );
  }
  if (statusQ.data.verified) return <ReplaceHref href={dest} />;
  if (second === "passkey") {
    return (
      <Gate mode="passkey">
        <PasskeyChallenge email={statusQ.data.email || ""} onPassed={() => void statusQ.refetch()} />
      </Gate>
    );
  }

  return (
    <Gate>
      {statusQ.data.enrolled ? (
        <Challenge
          locked={Boolean(statusQ.data.locked)}
          email={statusQ.data.email}
          onPassed={() => void statusQ.refetch()}
        />
      ) : (
        <Enroll email={statusQ.data.email || ""} onPassed={() => void statusQ.refetch()} />
      )}
    </Gate>
  );
}

function EmailLink({ token }: { token: string }) {
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const go = useMutation({
    mutationFn: () => acceptMfaEmailLink({ data: { token } }),
    onSuccess: () => {
      try {
        sessionStorage.removeItem(LINK_KEY);
      } catch {
        /* already cleared */
      }
      setBad(false);
      setNote("Confirmed. Go back to the screen that asked. This link cannot be used again.");
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "That link was not accepted.");
    },
  });
  return (
    <Gate>
      <p className="gate-note">This confirms the action in the email. There is no code to type.</p>
      {note ? <p className={bad ? "gate-error" : "gate-note"}>{note}</p> : null}
      <AccountButton type="button" disabled={go.isPending || Boolean(note && !bad)} onClick={() => go.mutate()}>
        {go.isPending ? "Confirming…" : "Confirm the secure link"}
      </AccountButton>
      <button
        type="button"
        className="gate-link mt-3"
        onClick={() => {
          try {
            sessionStorage.removeItem(LINK_KEY);
          } catch {
            /* already cleared */
          }
          window.location.href = "/mfa";
        }}
      >
        Back to the sign-in check
      </button>
    </Gate>
  );
}

function SignInAgain({ search }: { search: string }) {
  const to = signInHref(search);
  return to === "/login" ? <RedirectToSignIn /> : <ReplaceHref href={to} />;
}

function Gate({ children, mode = "authenticator" }: { children: React.ReactNode; mode?: "authenticator" | "passkey" }) {
  return (
    <AccountFrame
      wide
      lede={
        mode === "passkey" ? (
          <>
            <p>Confirm with the passkey on this device. The desk stays locked without it.</p>
            <p>An owner or developer can reset passkeys if this device cannot.</p>
          </>
        ) : (
          <>
            <p>Authenticator required. The desk stays locked without it.</p>
            <p>
              No app yet?{" "}
              <a className="gate-link" href="https://proton.me/authenticator" target="_blank" rel="noopener noreferrer">
                Get Proton Authenticator
              </a>
              . Free on phone and desktop.
            </p>
          </>
        )
      }
    >
      {children}
    </AccountFrame>
  );
}

function PasskeyChallenge({ email, onPassed }: { email: string; onPassed: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const go = useMutation({
    mutationFn: async () => {
      const begun = await mfaBeginPasskey();
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const response = await startAuthentication({ optionsJSON: begun.options });
      return mfaFinishPasskey({ data: { challengeId: begun.challengeId, response } });
    },
    onSuccess: (res) => {
      remember(res.token);
      onPassed();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "That passkey was not accepted."),
  });

  return (
    <div className="gate-form" data-testid="passkey-challenge">
      <p className="gate-note">
        Confirm with the passkey on this device{email ? <> for <span className="text-fg">{email}</span></> : null}.
      </p>
      {error ? <p className="gate-error">{error}</p> : null}
      <AccountButton type="button" disabled={go.isPending} onClick={() => go.mutate()}>
        {go.isPending ? "Waiting for the passkey…" : "Use passkey"}
      </AccountButton>
    </div>
  );
}

function PasskeyEnroll({ onPassed }: { onPassed: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const go = useMutation({
    mutationFn: async () => {
      const begun = await mfaBeginPasskeyEnroll();
      const { startRegistration } = await import("@simplewebauthn/browser");
      const response = await startRegistration({ optionsJSON: begun.options });
      return mfaFinishPasskeyEnroll({ data: { challengeId: begun.challengeId, response } });
    },
    onSuccess: (res) => {
      remember(res.token);
      onPassed();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "The passkey was not saved."),
  });

  return (
    <div className="gate-form" data-testid="passkey-enroll">
      <p className="gate-note">This shop requires a passkey. Add one on this device before the desk opens.</p>
      {error ? <p className="gate-error">{error}</p> : null}
      <AccountButton type="button" disabled={go.isPending} onClick={() => go.mutate()}>
        {go.isPending ? "Waiting for the passkey…" : "Add a passkey on this device"}
      </AccountButton>
    </div>
  );
}

function Challenge({ locked, email, onPassed }: { locked: boolean; email: string; onPassed: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const go = useMutation({
    mutationFn: () => mfaVerify({ data: { code } }),
    onSuccess: (res) => {
      remember(res.token);
      onPassed();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Code failed"),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    go.mutate();
  }

  return (
    <form className="gate-form" onSubmit={onSubmit}>
      <p className="gate-note">
        Open Proton Authenticator (or Aegis) for <span className="text-fg">{email || "this account"}</span>.
      </p>
      <label className="gate-field" htmlFor="mfa-code"><span>Six-digit code</span>
        <input
          id="mfa-code"
          className="font-mono tracking-[0.4em]"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          required
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          disabled={locked || go.isPending}
        />
      </label>
      {error ? <p className="gate-error">{error}</p> : null}
      {locked ? <p className="gate-error">Locked after bad codes. Wait 15 minutes.</p> : null}
      <AccountButton type="submit" disabled={locked || go.isPending || code.length !== 6}>
        {go.isPending ? "Checking…" : "Unlock desk"}
      </AccountButton>
    </form>
  );
}

function Enroll({ email, onPassed }: { email: string; onPassed: () => void }) {
  const begin = useQuery({
    queryKey: ["mfa-enroll", email],
    queryFn: () => mfaBeginEnroll(),
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    retry: false,
  });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const svg = begin.data?.svg || "";
  const png = begin.data?.png || "";
  const compact = begin.data?.compact || (begin.data?.grouped || "").replace(/\s/g, "");

  const confirm = useMutation({
    mutationFn: () => mfaConfirmEnroll({ data: { code } }),
    onSuccess: (res) => {
      remember(res.token);
      onPassed();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not enroll"),
  });

  if (begin.isPending) return <p className="gate-note">Minting a secret…</p>;
  if (begin.isError) {
    return (
      <p className="gate-error">
        {begin.error instanceof Error ? begin.error.message : "Enroll failed"}
      </p>
    );
  }

  return (
    <form
      className="gate-form"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        confirm.mutate();
      }}
    >
      <p className="gate-note">
        Ignore a striped box. Type the secret into Proton — letter O not zero, letter I not one. SHA-1, 6 digits, 30
        seconds. Stay on this page until the first code saves.
      </p>
      {svg ? (
        <div
          className="mx-auto aspect-square w-full max-w-56 bg-white p-3 sm:max-w-64 [&_svg]:block [&_svg]:h-full [&_svg]:w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : png ? (
        <img
          src={png}
          alt="Authenticator QR code"
          width={400}
          height={400}
          className="mx-auto block aspect-square w-full max-w-56 bg-white object-contain p-3 sm:max-w-64"
          style={{ imageRendering: "pixelated" }}
        />
      ) : (
        <div className="mx-auto aspect-square w-full max-w-56 bg-white sm:max-w-64" />
      )}
      <p className="select-all break-all font-mono text-sm tracking-wide text-fg">{begin.data?.grouped}</p>
      <p className="select-all break-all font-mono text-xs text-muted">{compact}</p>
      <p className="text-[11px] text-muted">
        {email || begin.data?.email} · O is the letter O. This alphabet has no zero.
      </p>
      <label className="gate-field" htmlFor="enroll-code"><span>First code from the phone</span>
        <input
          id="enroll-code"
          className="font-mono tracking-[0.4em]"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        />
      </label>
      {error ? <p className="gate-error">{error}</p> : null}
      <AccountButton type="submit" disabled={confirm.isPending || code.length !== 6}>
        {confirm.isPending ? "Saving…" : "Turn on authenticator"}
      </AccountButton>
    </form>
  );
}
