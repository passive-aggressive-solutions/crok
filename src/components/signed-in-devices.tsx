import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/auth/client";
import { listSignedInDevices, revokeSignedInDevice, signOutEverywhere } from "@/lib/signed-in-devices";

function when(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

async function leaveThisBrowser() {
  try {
    await signOut();
  } catch {
    window.location.assign("/");
  }
}

/**
 * Authenticator passes for one person: device, last used, created.
 * Revoke ends that device. Sign out everywhere ends every pass and every sign-in.
 * Omit userId for the signed-in person. An owner may pass someone else's id.
 */
export function SignedInDevices({ userId }: { userId?: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["signed-in-devices", userId ?? "self"],
    queryFn: () => listSignedInDevices({ data: userId ? { userId } : {} }),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["signed-in-devices", userId ?? "self"] });
  const revoke = useMutation({
    mutationFn: (sessionId: string) => revokeSignedInDevice({ data: { sessionId, userId } }),
    onSuccess: async (res) => {
      if (res.current) await leaveThisBrowser();
      else refresh();
    },
  });
  const everywhere = useMutation({
    mutationFn: () => signOutEverywhere({ data: userId ? { userId } : {} }),
    onSuccess: async (res) => {
      if (res.self) await leaveThisBrowser();
      else refresh();
    },
  });
  const devices = q.data?.devices ?? [];
  const busy = revoke.isPending || everywhere.isPending;

  return (
    <div data-testid="signed-in-devices">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-semibold tracking-tight">Signed-in devices</h3>
        <Button
          type="button"
          size="sm"
          variant="danger"
          disabled={busy || q.isPending}
          onClick={() => {
            if (
              window.confirm(
                "Sign out every device? Every device will need to sign in and use the authenticator again.",
              )
            ) {
              everywhere.mutate();
            }
          }}
        >
          {everywhere.isPending ? "Signing out…" : "Sign out everywhere"}
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted">
        Each device keeps its own authenticator pass. Signing out of one device leaves the others signed in.
      </p>
      {q.isPending ? <p className="mt-3 text-sm text-muted">Loading devices…</p> : null}
      {q.isError ? (
        <p className="mt-3 text-sm text-danger" role="alert">
          {q.error instanceof Error ? q.error.message : "Could not load devices"}
        </p>
      ) : null}
      {!q.isPending && !q.isError && devices.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No devices have a current authenticator pass.</p>
      ) : null}
      {devices.length > 0 ? (
        <ul className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border">
          {devices.map((d) => (
            <li key={d.sessionId} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  {d.device}
                  {d.current ? <span className="ml-2 text-xs font-normal text-muted">This device</span> : null}
                </p>
                <p className="text-[11px] text-muted">
                  Last used {when(d.lastUsed) || "—"} · Created {when(d.created) || "—"}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  const extra = d.current ? " This is the device you are using." : "";
                  if (
                    window.confirm(
                      `Sign ${d.device} out? That device will need to sign in and use the authenticator again.${extra}`,
                    )
                  ) {
                    revoke.mutate(d.sessionId);
                  }
                }}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {revoke.isError || everywhere.isError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {revoke.error instanceof Error
            ? revoke.error.message
            : everywhere.error instanceof Error
              ? everywhere.error.message
              : "Could not sign that device out"}
        </p>
      ) : null}
    </div>
  );
}
