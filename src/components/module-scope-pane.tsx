import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label, Select } from "@/components/ui/input";
import { Tree } from "@/components/ui/tree";
import { getModuleScope, saveModuleScope, type ScopeDesk } from "@/lib/module-scope";
import { LEAVE_PROMPT, unsavedActive } from "@/lib/save-standard";
import type { Branch } from "@/lib/ui/tree";

type Leaf = {
  id: string;
  label: string;
  checked: boolean;
  testId: string;
  onToggle: () => void;
};

type Share = { shopId: string; moduleId: string; locationId: number };

type Draft = {
  moduleId: string;
  locationIds: number[];
  shares: Share[];
};

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort((x, y) => x - y);
  const right = [...b].sort((x, y) => x - y);
  return left.every((id, index) => id === right[index]);
}

function shareKey(share: Share): string {
  return `${share.shopId}\n${share.moduleId}\n${share.locationId}`;
}

function sameShares(a: readonly Share[], b: readonly Share[]): boolean {
  const left = a.map(shareKey).sort();
  const right = b.map(shareKey).sort();
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function draftFrom(desk: ScopeDesk, moduleId: string): Draft {
  const row = desk.modules.find((mod) => mod.id === moduleId) ?? desk.modules[0];
  return {
    moduleId: row?.id ?? moduleId,
    locationIds: row?.locationIds ? [...row.locationIds] : [],
    shares: [...(row?.shares ?? [])],
  };
}

/**
 * Owner sets which offices a module uses, and which modules at which offices
 * in another company may read its parts. A share is read-only.
 */
export function ModuleScopePane() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["module-scope"], queryFn: () => getModuleScope() });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ask, setAsk] = useState(false);
  const [shareShopId, setShareShopId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const desk = q.data;
  const baseline = useMemo(() => (desk?.canEdit && draft ? draftFrom(desk, draft.moduleId) : null), [desk, draft?.moduleId]);
  const empty: Draft = { moduleId: "", locationIds: [], shares: [] };
  const { dirty } = useDirtyForm({
    value: draft ?? empty,
    baseline: baseline ?? empty,
    equals: (a, b) => a.moduleId === b.moduleId && sameIds(a.locationIds, b.locationIds) && sameShares(a.shares, b.shares),
  });

  useEffect(() => {
    if (!desk?.canEdit || draft) return;
    const estimate = desk.modules.find((mod) => mod.id === "estimate") ?? desk.modules[0];
    if (estimate) setDraft(draftFrom(desk, estimate.id));
  }, [desk, draft]);

  if (q.isPending) return <p className="text-sm text-muted">Loading scope…</p>;
  if (!desk?.canEdit || !draft || !baseline) {
    return <p className="text-sm text-muted">Only an owner can set a module's scope.</p>;
  }

  function pickModule(moduleId: string) {
    if (moduleId === draft!.moduleId) return;
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    setError(null);
    setDraft(draftFrom(desk!, moduleId));
  }

  function toggleLocation(id: number) {
    setDraft((current) => {
      if (!current) return current;
      const has = current.locationIds.includes(id);
      return {
        ...current,
        locationIds: has ? current.locationIds.filter((item) => item !== id) : [...current.locationIds, id],
      };
    });
  }

  function toggleShare(shopId: string, moduleId: string, locationId: number) {
    setDraft((current) => {
      if (!current) return current;
      const has = current.shares.some(
        (share) => share.shopId === shopId && share.moduleId === moduleId && share.locationId === locationId,
      );
      return {
        ...current,
        shares: has
          ? current.shares.filter(
              (share) => !(share.shopId === shopId && share.moduleId === moduleId && share.locationId === locationId),
            )
          : [...current.shares, { shopId, moduleId, locationId }],
      };
    });
  }

  const home: Branch<Leaf> = {
    id: "home",
    name: desk.shopName || "This company",
    folders: [],
    leaves: desk.locations.map((office) => ({
      id: `office-${office.id}`,
      label: office.name,
      checked: draft.locationIds.includes(office.id),
      testId: `scope-location-${office.id}`,
      onToggle: () => toggleLocation(office.id),
    })),
  };
  const shareCompany = desk.companies.find((company) => company.shopId === shareShopId) ?? null;
  const shareRoots: Branch<Leaf>[] = shareCompany
    ? desk.modules.map((mod) => ({
        id: mod.id,
        name: mod.label,
        folders: [],
        leaves: shareCompany.offices.map((office) => ({
          id: `${mod.id}:${office.id}`,
          label: office.name,
          checked: draft.shares.some(
            (share) => share.shopId === shareCompany.shopId && share.moduleId === mod.id && share.locationId === office.id,
          ),
          testId: `scope-share-${shareCompany.shopId}-${mod.id}-${office.id}`,
          onToggle: () => toggleShare(shareCompany.shopId, mod.id, office.id),
        })),
      }))
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="module-scope">
      <div className="flex shrink-0 flex-wrap items-end gap-3">
        <div className="w-fit">
          <Label htmlFor="module-scope-module">Module</Label>
          <Select
            id="module-scope-module"
            className="w-fit"
            data-testid="module-scope-module"
            value={draft.moduleId}
            onChange={(event) => pickModule(event.target.value)}
          >
            {desk.modules.map((mod) => (
              <option key={mod.id} value={mod.id}>
                {mod.label}
              </option>
            ))}
          </Select>
        </div>
        <StickySaveBar
          home="local"
          edge="inline"
          dirty={dirty}
          pending={pending}
          error={error}
          saveLabel="Save scope"
          onSave={() => setAsk(true)}
          onDiscard={() => {
            setError(null);
            setDraft(baseline);
          }}
        />
      </div>
      <p className="shrink-0 max-w-xl text-xs text-muted">
        Checked offices are the only locations this module uses. Clear every office to keep all of them. A share lets
        one module at the chosen offices read parts and part lists. It cannot change them.
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Tree
          label="Module offices"
          testId="module-scope-tree"
          roots={[home]}
          loose={[]}
          leafId={(leaf) => leaf.id}
          leafLabel={(leaf) => leaf.label}
          empty="No offices yet."
          renderLeaf={(leaf) => (
            <label className="inline-flex w-fit items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-3.5"
                data-testid={leaf.testId}
                checked={leaf.checked}
                onChange={leaf.onToggle}
              />
              {leaf.label}
            </label>
          )}
        />
        {desk.locations.length === 0 ? (
          <p className="px-2 text-xs text-muted">No offices yet. This module keeps the whole company.</p>
        ) : null}
        <div className="mt-3 flex w-fit flex-col gap-1" data-testid="module-scope-companies">
          <p className="text-xs font-medium">Share with</p>
          {desk.companies.length === 0 ? <p className="text-xs text-muted">No other company on this install.</p> : null}
          {desk.companies.map((company) => {
            const count = draft.shares.filter((share) => share.shopId === company.shopId).length;
            return (
              <Button
                key={company.shopId}
                type="button"
                size="sm"
                variant="secondary"
                className="w-fit"
                data-testid={`scope-share-open-${company.shopId}`}
                onClick={() => setShareShopId(company.shopId)}
              >
                {company.name}
                {count ? ` (${count})` : ""}
              </Button>
            );
          })}
        </div>
      </div>
      {shareCompany ? (
        <Dialog label={`Share with ${shareCompany.name}`} onClose={() => setShareShopId(null)}>
          <p className="font-semibold">{shareCompany.name}</p>
          <p className="text-sm text-muted">Choose the module and the offices that may read these parts.</p>
          <Tree
            label={`${shareCompany.name} modules`}
            testId="module-scope-share-tree"
            roots={shareRoots}
            loose={[]}
            leafId={(leaf) => leaf.id}
            leafLabel={(leaf) => leaf.label}
            empty="That company has no offices."
            renderLeaf={(leaf) => (
              <label className="inline-flex w-fit items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-3.5"
                  data-testid={leaf.testId}
                  checked={leaf.checked}
                  onChange={leaf.onToggle}
                />
                {leaf.label}
              </label>
            )}
          />
          <Button type="button" size="sm" className="w-fit" onClick={() => setShareShopId(null)}>
            Done
          </Button>
        </Dialog>
      ) : null}
      {ask ? (
        <Dialog label="Save scope" onClose={() => setAsk(false)}>
          <p className="font-semibold">Save scope</p>
          <p className="text-sm text-muted">Confirm this module's offices and shares.</p>
          <MajorStepUp
            action="module.scope"
            scope={`${desk.shopId}:${draft.moduleId}`}
            idPrefix="module-scope"
            onGrant={(grantId) => {
              if (!grantId) return;
              setAsk(false);
              setPending(true);
              setError(null);
              void saveModuleScope({
                data: {
                  moduleId: draft.moduleId,
                  locationIds: draft.locationIds,
                  shares: draft.shares,
                  grantId,
                },
              })
                .then(() => qc.invalidateQueries({ queryKey: ["module-scope"] }))
                .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save"))
                .finally(() => setPending(false));
            }}
          />
        </Dialog>
      ) : null}
    </div>
  );
}
