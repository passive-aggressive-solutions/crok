import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { MFA_STORE_KEY } from "@/lib/legacy-keys";
import { mfaBeginPasskey, mfaFinishPasskey, mfaStatus } from "@/lib/mfa";
import { mfaHrefFor } from "@/lib/post-sign-in";

function storedToken(): string | undefined {
  try {
    return sessionStorage.getItem(MFA_STORE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Shown in place of "MFA required". The sign-in check for this device ran out, so
 * ask for it right here: passkey first, then reload what failed. Any other second
 * step (authenticator, enrol) goes to the normal /mfa screen and comes back here.
 */
export function MfaRecover() {
  const client = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const [error, setError] = useState<string | null>(null);
  const status = useQuery({
    queryKey: ["mfa-recover"],
    queryFn: () => mfaStatus({ data: { token: storedToken() } }),
    retry: false,
  });
  const href = mfaHrefFor(pathname, searchStr);
  const go = useMutation({
    mutationFn: async () => {
      const begun = await mfaBeginPasskey();
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const response = await startAuthentication({ optionsJSON: begun.options });
      return mfaFinishPasskey({ data: { challengeId: begun.challengeId, response } });
    },
    onSuccess: async (res) => {
      try {
        sessionStorage.setItem(MFA_STORE_KEY, res.token);
      } catch {
        /* the cookie still carries the pass */
      }
      setError(null);
      await client.invalidateQueries({ queryKey: ["mfa"] });
      await client.invalidateQueries({ predicate: (query) => query.state.status === "error" });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "That passkey was not accepted."),
  });
  const passkey = status.data?.second === "passkey" && !status.data.verified;
  return (
    <div className="space-y-2" data-testid="mfa-recover">
      <p className="text-sm text-fg">Your sign-in check ran out. Confirm it to load this screen.</p>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {passkey ? (
          <Button type="button" variant="secondary" disabled={go.isPending} onClick={() => go.mutate()}>
            {go.isPending ? "Waiting for the passkey…" : "Use passkey"}
          </Button>
        ) : null}
        <a
          href={href}
          className="text-sm text-muted underline"
          data-testid="mfa-recover-link"
        >
          {passkey ? "Use another way" : "Open the sign-in check"}
        </a>
      </div>
    </div>
  );
}
