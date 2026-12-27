import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StepUpButton } from "@/components/step-up-button";
import { getShopSignInPolicy, setShopPasskeyOnly } from "@/lib/auth/passkey-admin";

/**
 * Company switch on My settings, Security tab: passkey-only sign-in. Owner only, off by default.
 * Saving asks for the step-up method first. People without a passkey keep their password.
 */
export function PasskeyOnlySetting() {
  const qc = useQueryClient();
  const policy = useQuery({ queryKey: ["shop-sign-in-policy"], queryFn: () => getShopSignInPolicy() });
  const [picked, setPicked] = useState<boolean | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const saved = Boolean(policy.data?.passkeyOnly);
  const value = picked ?? saved;
  const dirty = picked != null && picked !== saved;

  const save = useMutation({
    mutationFn: (grantId: string) => setShopPasskeyOnly({ data: { passkeyOnly: value, grantId } }),
    onSuccess: async (res) => {
      setBad(false);
      setNote(res.passkeyOnly ? "Passkey-only sign-in is on." : "Passkey-only sign-in is off.");
      setPicked(null);
      await qc.invalidateQueries({ queryKey: ["shop-sign-in-policy"] });
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "The setting was not saved.");
    },
  });

  if (!policy.data?.canChange) return null;
  return (
    <div className="grid gap-2" data-testid="passkey-only-setting">
      <h3 className="font-display text-lg font-semibold tracking-tight">Company sign-in</h3>
      <label className="flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="passkey-only-toggle"
          checked={value}
          disabled={save.isPending}
          onChange={(e) => setPicked(e.target.checked)}
        />
        <span>Passkey-only sign-in</span>
      </label>
      <p className="text-sm text-muted">
        On: people with a passkey sign in with it alone, and their password is refused. People with no passkey keep
        their password until they add one. An owner or developer can still reset a lost passkey.
      </p>
      <StepUpButton
        label={value ? "Turn on passkey-only" : "Turn off passkey-only"}
        action="passkey.only"
        scope={policy.data.shopId}
        idPrefix="passkey-only"
        ready={dirty}
        busy={save.isPending}
        onGranted={(grantId) => save.mutate(grantId)}
      />
      {note ? <p className={bad ? "text-sm text-danger" : "text-sm text-muted"}>{note}</p> : null}
    </div>
  );
}
