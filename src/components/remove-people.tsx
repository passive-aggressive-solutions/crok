import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { Button } from "@/components/ui/button";
import { DEFAULT_REMOVE_DOMAIN } from "@/lib/remove-people-core";
import { removePeopleApply, removePeoplePreview } from "@/lib/remove-people";

/** Diagnostics → Authenticated Users > Remove people (owner only). Also on /desk?pane=lock. Dry run first; nothing changes until Confirm. */
export function RemovePeople() {
  const qc = useQueryClient();
  const [typed, setTyped] = useState(DEFAULT_REMOVE_DOMAIN);
  const [domain, setDomain] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const preview = useQuery({
    queryKey: ["remove-people", domain],
    queryFn: () => removePeoplePreview({ data: { domain: domain ?? undefined } }),
    enabled: domain !== null,
  });
  const apply = useMutation({
    mutationFn: () => removePeopleApply({ data: { domain: domain ?? "", keys: [...picked], confirm: "REMOVE", grantId: grant ?? "" } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(grant, row.proof, `Removed ${row.removed.length}: ${row.removed.join(", ")}. It's in the Log.`);
      setPicked(new Set());
      setConfirm("");
      setGrant(null);
      setOutcome(noted);
      if (!noted.ok) return;
      void qc.invalidateQueries({ queryKey: ["remove-people"] });
      void qc.invalidateQueries({ queryKey: ["mfa-people"] });
    },
  });
  const people = preview.data?.people ?? [];
  const toggle = (k: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <section className="mt-8" data-help="remove-people">
      <h2 className="font-display text-lg font-semibold">Remove people</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Shows everyone with an email at a domain. People who fully passed MFA are kept. Removing someone signs them out,
        clears their sign-in and authenticator, and sets them Inactive. Their time, notes and files stay.
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPicked(new Set());
          setDomain(typed);
          void qc.invalidateQueries({ queryKey: ["remove-people"] });
        }}
      >
        <label className="text-sm" htmlFor="rp-domain">Domain</label>
        <input id="rp-domain" className="rounded border border-border bg-raised px-2 py-1 text-sm" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <Button type="submit" size="sm" data-testid="rp-dry-run">Dry run</Button>
      </form>
      {preview.error ? <p className="mt-2 text-sm text-danger">{String((preview.error as Error).message)}</p> : null}
      {domain !== null && preview.isFetched && !people.length ? <p className="mt-3 text-sm text-muted">Nobody at {preview.data?.domain}.</p> : null}
      {people.length ? (
        <ul className="mt-3 divide-y divide-border overflow-hidden rounded-xl border border-border" data-testid="rp-list">
          {people.map((p) => (
            <li key={p.key} className="flex items-start gap-3 px-4 py-3">
              <input
                type="checkbox"
                aria-label={`Remove ${p.email}`}
                disabled={!p.selectable}
                checked={picked.has(p.key)}
                onChange={() => toggle(p.key)}
                className="mt-1"
              />
              <div className="min-w-0 text-sm">
                <p className="font-medium">{p.name || p.email} <span className="font-mono text-[11px] text-muted">{p.email}</span></p>
                <p className="text-xs text-muted">
                  {p.role} · {p.active ? "active" : "inactive"} · MFA {p.mfa}
                  {p.userId ? "" : " · never signed in"}
                  {p.keepReason ? ` · ${p.keepReason}` : ""}
                  {p.mayFinishMfa === false ? " · made without an invite: can't finish MFA" : ""}
                </p>
                <p className="text-xs text-muted">
                  {Object.keys(p.links).length
                    ? Object.entries(p.links).map(([k, n]) => `${k}: ${n}`).join(", ")
                    : "No linked records."}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {picked.size ? (
        <div className="mt-3 grid max-w-xl gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm" htmlFor="rp-confirm">Type REMOVE to confirm {picked.size}</label>
            <input id="rp-confirm" className="rounded border border-border bg-raised px-2 py-1 text-sm" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          <MajorStepUp action="people.remove" scope={domain ?? ""} onGrant={setGrant} idPrefix="people-remove" />
          <Button type="button" size="sm" variant="danger" disabled={confirm !== "REMOVE" || grant === null || apply.isPending} onClick={() => apply.mutate()}>
            Remove {picked.size}
          </Button>
        </div>
      ) : null}
      {apply.error ? <p className="mt-2 text-sm text-danger">{String((apply.error as Error).message)}</p> : null}
      {outcome ? <p className={outcome.ok ? "mt-2 text-sm" : "mt-2 text-sm text-danger"}>{outcome.text}</p> : null}
    </section>
  );
}
