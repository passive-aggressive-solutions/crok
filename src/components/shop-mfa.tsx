import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { SignedInDevices } from "@/components/signed-in-devices";
import { useDiagnosticsWrite } from "@/components/diagnostics-mode";
import { listMfaPeople, resetMfa } from "@/lib/mfa";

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

export function ShopMfa({ hideTitle }: { hideTitle?: boolean }) {
  const canWrite = useDiagnosticsWrite();
  const qc = useQueryClient();
  const peopleQ = useQuery({
    queryKey: ["mfa-people"],
    queryFn: () => listMfaPeople(),
  });
  const reset = useMutation({
    mutationFn: (userId: string) => resetMfa({ data: { userId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mfa-people"] });
    },
  });
  const people = peopleQ.data ?? [];

  return (
    <div>
      {hideTitle ? null : (
        <h2 className="font-display text-xl font-semibold tracking-tight">Authenticated Users</h2>
      )}
      <p className={hideTitle ? "max-w-2xl text-sm text-muted" : "mt-1 max-w-2xl text-sm text-muted"}>
        MFA is the shop door. Reset only clears the authenticator — the email and password stay.
        They Sign in with the same password, then scan a new barcode. Do not use Set password again.
      </p>
      <ul className="mt-4 divide-y divide-border overflow-hidden rounded-xl border border-border">
        {people.length === 0 ? (
          <li className="px-4 py-6 text-sm text-muted">No shop logins yet.</li>
        ) : (
          people.map((p) => (
            <li key={p.userId} className="px-4 py-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{p.name || p.email}</p>
                  <p className="font-mono text-[11px] text-muted">
                    {p.email} · {p.enrolled ? "enrolled" : p.pending ? "enroll started" : "not enrolled"}
                    {p.enrolledAt ? ` · ${when(p.enrolledAt)}` : ""}
                  </p>
                </div>
                {canWrite && (p.enrolled || p.pending) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={reset.isPending}
                    onClick={() => reset.mutate(p.userId)}
                  >
                    Reset MFA
                  </Button>
                ) : (
                  <span className="text-xs text-muted">{p.enrolled || p.pending ? "Enrolled" : "Sign in, then enroll"}</span>
                )}
              </div>
              <PersonDevices userId={p.userId} />
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

/** Per-user device list on this same screen. Opens in place; no second page. */
function PersonDevices({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button
        type="button"
        className="text-sm text-muted underline underline-offset-2 hover:text-fg"
        aria-expanded={open}
        onClick={() => setOpen((on) => !on)}
      >
        {open ? "Hide signed-in devices" : "Signed-in devices"}
      </button>
      {open ? (
        <div className="mt-3">
          <SignedInDevices userId={userId} />
        </div>
      ) : null}
    </div>
  );
}
