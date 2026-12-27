import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  cleanTiers,
  MAX_TIERS,
  roleListKey,
  roleMatchesKey,
  tierProblems,
  type Tier,
} from "@/lib/contract-review-core";
import { getContractReviewSettings, saveContractReviewSettings, type ContractRole } from "@/lib/contract-review";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

function roleTitle(key: string): string {
  return key
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

type Draft = {
  required: boolean;
  tiers: Tier[];
  ranks: { slug: string; rank: number | null }[];
};

function draftFrom(required: boolean, tiers: Tier[], roles: ContractRole[]): Draft {
  return {
    required,
    tiers: cleanTiers(tiers),
    ranks: roles.map((role) => ({ slug: role.slug, rank: role.rank })),
  };
}

/**
 * Tiers and role ranks for contract review. One save for the whole tab.
 * Estimate sign-off on the Estimates tab is unchanged.
 */
export function ContractReviewSettings({ onDirty }: { onDirty: (dirty: boolean) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["contract-review-settings"], queryFn: () => getContractReviewSettings() });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const data = q.data;
  const loaded = data?.ready && data.canEdit ? draftFrom(data.required, data.tiers, data.roles) : null;
  const cur = draft ?? loaded;
  const dirty = Boolean(loaded && cur && JSON.stringify(cur) !== JSON.stringify(loaded));
  const problems = cur ? tierProblems(cleanTiers(cur.tiers)) : [];
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  const save = useMutation({
    mutationFn: (next: Draft) => saveContractReviewSettings({ data: next }),
    onSuccess: () => {
      setError("");
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["contract-review-settings"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  if (q.isPending) return <p className="text-sm text-muted">Loading contract review…</p>;
  if (!data?.ready) {
    return <p className="text-sm text-muted">Contract review settings are not on this database yet.</p>;
  }
  if (!cur || !loaded) return <p className="text-sm text-muted">Only an owner or admin can change contract review.</p>;
  const roles = data.roles;
  const form = cur;
  const setTiers = (tiers: Tier[]) => setDraft({ ...form, tiers });
  const toggleRole = (index: number, slot: "sig1Roles" | "sig2Roles", role: ContractRole, on: boolean) => {
    const key = roleListKey(role.slug, role.label);
    setTiers(
      form.tiers.map((tier, i) => {
        if (i !== index) return tier;
        const without = tier[slot].filter((item) => !roleMatchesKey(role.slug, role.label, item));
        return { ...tier, [slot]: on ? [...without, key] : without };
      }),
    );
  };
  const dropUnmatched = (index: number, slot: "sig1Roles" | "sig2Roles", key: string) => {
    setTiers(form.tiers.map((tier, i) => (i === index ? { ...tier, [slot]: tier[slot].filter((item) => item !== key) } : tier)));
  };
  return (
    <section className="grid min-h-0 gap-3 overflow-y-auto rounded-xl border border-border bg-surface p-4" data-testid="contract-review-settings">
      <StickySaveBar
        edge="top"
        dirty={dirty}
        pending={save.isPending}
        valid={problems.length === 0}
        error={error || (dirty && problems.length ? problems.join(" ") : "")}
        saveLabel="Save contract review"
        onSave={() => save.mutate(cur)}
        onDiscard={() => {
          setDraft(null);
          setError("");
        }}
      />
      <p className="text-sm text-muted">
        Who may sign a contract review, by amount. A higher rank covers a lower one.
        {data.writesCompanyDefault
          ? " You are editing the company default tiers. Ranks are the roles on your shop."
          : " These tiers and ranks are for this shop."}
        {" "}Accept waits until every signature or parent-company approval these tiers list is on the review.
      </p>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={cur.required}
          onChange={(e) => setDraft({ ...cur, required: e.target.checked })}
        />
        Contract review required
      </label>
      <p className="text-xs text-muted">
        Leave “Include this amount” off when the amount should fall in the next tier.
        Leave a signature’s roles empty when that signature is not required.
        The last tier can have no upper amount.
      </p>
      {cur.tiers.map((tier, i) => {
        const open = tier.ceiling == null;
        const unmatched = (keys: string[]) => keys.filter((key) => !roles.some((role) => roleMatchesKey(role.slug, role.label, key)));
        return (
          <div key={tier.sortOrder} className="grid gap-2 rounded-sm border border-border p-3" data-testid="contract-review-tier">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>{open ? "No upper amount" : "Through $"}</span>
              {open ? null : (
                <Input
                  className="w-36"
                  type="number"
                  min={1}
                  step="0.01"
                  aria-label={`Tier ${i + 1} amount`}
                  value={tier.ceiling ?? ""}
                  onChange={(e) =>
                    setTiers(cur.tiers.map((row, j) => (j === i ? { ...row, ceiling: Number(e.target.value) } : row)))
                  }
                />
              )}
              <label className="flex min-h-10 items-center gap-2">
                <input
                  type="checkbox"
                  checked={open}
                  onChange={(e) =>
                    setTiers(
                      cur.tiers.map((row, j) =>
                        j === i ? { ...row, ceiling: e.target.checked ? null : (row.ceiling ?? 50000), inclusive: e.target.checked ? false : row.inclusive } : row,
                      ),
                    )
                  }
                />
                No upper amount
              </label>
              <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setTiers(cur.tiers.filter((_, j) => j !== i))}>
                Remove
              </Button>
            </div>
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={open}
                checked={!open && tier.inclusive}
                onChange={(e) => setTiers(cur.tiers.map((row, j) => (j === i ? { ...row, inclusive: e.target.checked } : row)))}
              />
              Include this amount
            </label>
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={tier.external}
                onChange={(e) => setTiers(cur.tiers.map((row, j) => (j === i ? { ...row, external: e.target.checked } : row)))}
              />
              Parent company approval
            </label>
            {(["sig1Roles", "sig2Roles"] as const).map((slot) => (
              <div key={slot} className="grid gap-1">
                <span className="text-xs text-muted">{slot === "sig1Roles" ? "Signature 1" : "Signature 2"}</span>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {roles.map((role) => (
                    <label key={`${slot}-${role.slug}`} className="flex min-h-10 items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={tier[slot].some((key) => roleMatchesKey(role.slug, role.label, key))}
                        onChange={(e) => toggleRole(i, slot, role, e.target.checked)}
                      />
                      {role.label}
                    </label>
                  ))}
                  {unmatched(tier[slot]).map((key) => (
                    <button
                      key={`${slot}-${key}`}
                      type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-xs"
                      onClick={() => dropUnmatched(i, slot, key)}
                    >
                      {roleTitle(key)} ×
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <p className="text-xs text-muted">
              {open ? "Above the last amount" : `${tier.inclusive ? "Through" : "Under"} ${money(tier.ceiling ?? 0)}`}
              {tier.external ? ". Parent company approval." : ""}
            </p>
          </div>
        );
      })}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={cur.tiers.length >= MAX_TIERS}
        onClick={() => {
          const capped = cur.tiers.filter((tier) => tier.ceiling != null);
          const last = capped[capped.length - 1]?.ceiling ?? 0;
          const next: Tier = {
            sortOrder: cur.tiers.length + 1,
            ceiling: last > 0 ? last * 2 : 50000,
            inclusive: false,
            sig1Roles: [],
            sig2Roles: [],
            external: false,
          };
          const open = cur.tiers.filter((tier) => tier.ceiling == null);
          setTiers([...capped, next, ...open]);
        }}
      >
        Add tier
      </Button>
      <h2 className="text-sm font-semibold">Role ranks</h2>
      <p className="text-xs text-muted">Blank means this role does not outrank another. A higher number is a higher rank.</p>
      {roles.length === 0 ? <p className="text-sm text-muted">No roles on this shop yet.</p> : null}
      <div className="grid gap-2">
        {roles.map((role) => {
          const rank = cur.ranks.find((row) => row.slug === role.slug)?.rank;
          return (
            <label key={role.slug} className="flex min-h-10 flex-wrap items-center gap-2 text-sm" data-testid="contract-review-rank">
              <span className="min-w-40">{role.label}</span>
              <Input
                className="w-28"
                type="number"
                min={0}
                max={1000}
                step={1}
                aria-label={`Rank for ${role.label}`}
                value={rank ?? ""}
                onChange={(e) => {
                  const next = e.target.value === "" ? null : Number(e.target.value);
                  setDraft({
                    ...cur,
                    ranks: cur.ranks.map((row) => (row.slug === role.slug ? { ...row, rank: next } : row)),
                  });
                }}
              />
            </label>
          );
        })}
      </div>
    </section>
  );
}
