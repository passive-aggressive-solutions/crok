import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  majorStepDecision,
  majorStepFailureNote,
  majorStepFailureResult,
  type MajorAction,
  type MfaMethod,
} from "@/lib/auth/mfa-methods-core";
import {
  beginMajorStepUp,
  finishPasskeyMajorStep,
  finishTotpMajorStep,
  mfaMethodStatus,
  pollMfaStep,
} from "@/lib/mfa-methods";

const LABEL: Record<MfaMethod, string> = {
  passkey: "Passkey",
  email: "Secure email link",
  totp: "Authenticator",
};

/**
 * One confirm for a major delete, import, or restore. Challenges the default
 * method. Another enrolled method can be used instead. SMS is not offered.
 */
export function MajorStepUp({
  action,
  scope,
  onGrant,
  idPrefix,
}: {
  action: MajorAction;
  scope: string;
  onGrant: (grantId: string | null) => void;
  idPrefix: string;
}) {
  const status = useQuery({ queryKey: ["mfa-methods"], queryFn: () => mfaMethodStatus() });
  const [override, setOverride] = useState<MfaMethod | null>(null);
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [challengeGrant, setChallengeGrant] = useState<string | null>(null);
  const sent = useRef(false);
  const onGrantRef = useRef(onGrant);
  onGrantRef.current = onGrant;

  const enrolled = (status.data?.methods ?? []).flatMap((row) => (row?.method ? [row.method] : []));
  const named = status.data?.defaultMethod;
  const method = override ?? (named && enrolled.includes(named) ? named : enrolled[0] ?? null);
  const decision = majorStepDecision({
    loaded: status.isSuccess && status.data != null,
    failed: status.isError,
    required: status.data?.required,
  });
  const reportedGrant = decision.grant === "" ? "" : decision.prompt && done && challengeGrant ? challengeGrant : null;

  useEffect(() => {
    sent.current = false;
    setDone(false);
    setChallengeGrant(null);
    setChallengeId("");
    setNote(null);
    setCode("");
    onGrantRef.current(decision.grant === "" ? "" : null);
  }, [action, scope, method, decision.grant]);

  useEffect(() => {
    onGrantRef.current(reportedGrant);
  }, [reportedGrant]);

  useEffect(() => {
    if (!challengeId || done) return;
    let stop = false;
    const timer = setInterval(() => {
      void pollMfaStep({ data: { challengeId } })
        .then((row) => {
          if (stop || !row.grantId || sent.current) return;
          sent.current = true;
          setChallengeGrant(row.grantId);
          setDone(true);
        })
        .catch(() => undefined);
    }, 2000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [challengeId, done]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      const failed = majorStepFailureResult(err);
      sent.current = false;
      setDone(failed.done);
      setChallengeGrant(failed.grant);
      setNote(failed.note);
      onGrantRef.current(failed.grant);
    } finally {
      setBusy(false);
    }
  }

  if (status.isPending) return <p className="text-xs text-muted">Checking your sign-in method…</p>;
  if (!decision.prompt && !decision.confirmed) {
    const loadNote = !status.isError
      ? "Could not check the sign-in method. Try again."
      : status.error instanceof Error
        ? majorStepFailureNote(status.error)
        : "Could not load sign-in methods.";
    return <p className="text-xs text-danger">{loadNote}</p>;
  }
  if (decision.confirmed || (done && challengeGrant)) return null;
  if (!method || !enrolled.length) {
    return (
      <p className="text-xs text-danger">
        Enroll a passkey, a secure email link, or an authenticator in Settings before this.
      </p>
    );
  }

  return (
    <div className="grid gap-2" data-testid={`${idPrefix}-step`} data-gamepad-guard="step-up">
      <p className="text-xs text-muted">
        Confirm with {LABEL[method]}. This is separate from the sign-in on this device.
      </p>
      {method === "totp" ? (
        <div>
          <Label htmlFor={`${idPrefix}-code`}>Authenticator code</Label>
          <Input
            id={`${idPrefix}-code`}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            disabled={busy}
          />
          <Button
            type="button"
            className="mt-2"
            variant="secondary"
            disabled={busy || code.trim().length < 6}
            onClick={() =>
              void run(async () => {
                const row = await finishTotpMajorStep({ data: { action, scope, code } });
                if (!row?.grantId) throw new Error("The authenticator was not confirmed.");
                sent.current = true;
                setChallengeGrant(row.grantId);
                setDone(true);
              })
            }
          >
            {busy ? "Checking…" : "Confirm authenticator"}
          </Button>
        </div>
      ) : null}
      {method === "passkey" ? (
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const begun = await beginMajorStepUp({ data: { action, scope, method: "passkey" } });
              if (!begun || begun.method !== "passkey" || !begun.options) {
                throw new Error("A passkey was not offered. Use the authenticator instead.");
              }
              const { startAuthentication } = await import("@simplewebauthn/browser");
              const response = await startAuthentication({ optionsJSON: begun.options });
              const row = await finishPasskeyMajorStep({ data: { challengeId: begun.challengeId, response } });
              if (!row?.grantId) throw new Error("That passkey was not accepted.");
              sent.current = true;
              setChallengeGrant(row.grantId);
              setDone(true);
            })
          }
        >
          {busy ? "Waiting for the passkey…" : "Use passkey"}
        </Button>
      ) : null}
      {method === "email" ? (
        <div>
          <Button
            type="button"
            variant="secondary"
            disabled={busy || Boolean(challengeId)}
            onClick={() =>
              void run(async () => {
                const begun = await beginMajorStepUp({ data: { action, scope, method: "email" } });
                if (!begun.challengeId) throw new Error("The secure link was not sent.");
                setChallengeId(begun.challengeId);
                setNote("Open the secure link in the email. This page waits here. The message has no code to type.");
              })
            }
          >
            {challengeId ? "Waiting for the link…" : "Email a secure link"}
          </Button>
        </div>
      ) : null}
      {enrolled.filter((item) => item !== method).length ? (
        <div className="flex flex-wrap gap-2">
          {enrolled
            .filter((item) => item !== method)
            .map((item) => (
              <Button key={item} type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOverride(item)}>
                Use {LABEL[item]} instead
              </Button>
            ))}
        </div>
      ) : null}
      {note ? <p className="text-xs text-muted">{note}</p> : null}
    </div>
  );
}
