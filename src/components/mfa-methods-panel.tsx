import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import type { MfaMethod } from "@/lib/auth/mfa-methods-core";
import {
  answerMfaOffer,
  beginEmailEnroll,
  beginPasskeyEnroll,
  completeMfaEmailEnroll,
  finishPasskeyEnroll,
  mfaMethodStatus,
  pollMfaStep,
  setMfaDefault,
} from "@/lib/mfa-methods";

const LABEL: Record<MfaMethod, string> = {
  passkey: "Passkey",
  email: "Secure email link",
  totp: "Authenticator",
};

/**
 * First sign-in offer, and the security section on My settings.
 * A passkey on this device can become the default. The authenticator stays available.
 */
export function MfaMethodsPanel({
  mode,
  onDone,
}: {
  mode: "offer" | "settings";
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["mfa-methods"], queryFn: () => mfaMethodStatus() });
  const [picked, setPicked] = useState<MfaMethod | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const [mailId, setMailId] = useState("");
  const current = status.data?.defaultMethod ?? null;
  const selected = picked ?? current;
  const dirty = Boolean(selected && current && selected !== current);

  useEffect(() => {
    if (!mailId) return;
    let finished = false;
    const timer = setInterval(() => {
      void pollMfaStep({ data: { challengeId: mailId } })
        .then(async (row) => {
          if (finished || !row.grantId) return;
          finished = true;
          setMailId("");
          await completeMfaEmailEnroll({ data: { grantId: row.grantId, setDefault: selected === "email" || !current } });
          setBad(false);
          setNote("Secure email link is on.");
          await qc.invalidateQueries({ queryKey: ["mfa-methods"] });
        })
        .catch((err) => {
          setBad(true);
          setNote(err instanceof Error ? err.message : "The email link was not confirmed.");
        });
    }, 2000);
    return () => clearInterval(timer);
  }, [mailId, qc, selected, current]);

  function fail(err: unknown, fallback: string) {
    setBad(true);
    setNote(err instanceof Error ? err.message : fallback);
  }

  const saveDefault = useMutation({
    mutationFn: () => setMfaDefault({ data: { method: selected || "" } }),
    onSuccess: async () => {
      setBad(false);
      setNote("Default method saved.");
      setPicked(null);
      await qc.invalidateQueries({ queryKey: ["mfa-methods"] });
    },
    onError: (err) => fail(err, "The default was not saved."),
  });

  const passkey = useMutation({
    mutationFn: async () => {
      const begun = await beginPasskeyEnroll();
      const { startRegistration } = await import("@simplewebauthn/browser");
      const response = await startRegistration({ optionsJSON: begun.options });
      await finishPasskeyEnroll({
        data: { challengeId: begun.challengeId, response, setDefault: mode === "offer" || !current },
      });
    },
    onSuccess: async () => {
      setBad(false);
      setNote("Passkey saved on this device.");
      await qc.invalidateQueries({ queryKey: ["mfa-methods"] });
    },
    onError: (err) => fail(err, "The passkey was not saved."),
  });

  const email = useMutation({
    mutationFn: () => beginEmailEnroll(),
    onSuccess: (row) => {
      setBad(false);
      setMailId(row.challengeId);
      setNote("Open the secure link in your email. This page waits. The message has no code to type.");
    },
    onError: (err) => fail(err, "The secure link was not sent."),
  });

  const skip = useMutation({
    mutationFn: () => answerMfaOffer({ data: { method: selected || undefined } }),
    onSuccess: () => onDone?.(),
    onError: (err) => fail(err, "Could not save that choice."),
  });

  const methods = status.data?.methods ?? [];
  const busy = saveDefault.isPending || passkey.isPending || email.isPending || skip.isPending;

  return (
    <div className="mt-4 grid gap-3" data-testid={mode === "offer" ? "mfa-offer" : "mfa-methods"}>
      <div>
        <h3 className="font-display text-lg font-semibold tracking-tight">
          {mode === "offer" ? "Choose a method for deletes and imports" : "Step-up method"}
        </h3>
        <p className="mt-1 text-sm text-muted">
          A delete, import, or restore asks for the default method. A passkey on this device is the one to add.
          A secure email link is an https link with no code in the message. The authenticator stays available.
        </p>
      </div>
      {status.isPending ? <p className="text-sm text-muted">Loading methods…</p> : null}
      {methods.length ? (
        <fieldset className="grid gap-1">
          <legend className="text-sm">Default method</legend>
          {methods.map((row) => (
            <label key={row.method} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`${mode}-mfa-default`}
                checked={selected === row.method}
                onChange={() => setPicked(row.method)}
              />
              <span>
                {LABEL[row.method]}
                {row.locked ? " (locked)" : ""}
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="text-sm text-muted">No step-up method yet. Add a passkey or a secure email link.</p>
      )}
      {mode === "settings" ? (
        <Button type="button" disabled={!dirty || busy || !selected} onClick={() => saveDefault.mutate()}>
          {saveDefault.isPending ? "Saving…" : "Save default"}
        </Button>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => passkey.mutate()}>
          {passkey.isPending ? "Waiting for the passkey…" : "Add a passkey on this device"}
        </Button>
        <Button type="button" variant="secondary" disabled={busy || Boolean(mailId)} onClick={() => email.mutate()}>
          {mailId ? "Waiting for the link…" : "Email a secure link"}
        </Button>
        {mode === "offer" ? (
          <Button type="button" disabled={busy || !selected} onClick={() => skip.mutate()}>
            {skip.isPending ? "Saving…" : "Continue"}
          </Button>
        ) : null}
      </div>
      {note ? <p className={bad ? "text-sm text-danger" : "text-sm text-muted"}>{note}</p> : null}
    </div>
  );
}
