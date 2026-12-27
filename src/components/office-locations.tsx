import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MutationStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  archiveOfficeLocation,
  createOfficeLocation,
  listOfficeLocations,
  reorderOfficeLocations,
  restoreOfficeLocation,
  setMainOfficeLocation,
  updateOfficeLocation,
} from "@/lib/office-locations";
import { OfficeClock } from "@/components/office-clock";
import { TimeZoneSelect } from "@/components/time-zone-select";
import { officeLabel, type OfficeLocation } from "@/lib/office-locations-core";
import { LEAVE_PROMPT } from "@/lib/save-standard";
import { DEFAULT_OFFICE_TIME_ZONE } from "@/lib/time-zones";

type Draft = {
  name: string;
  code: string;
  address1: string;
  address2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string;
  timeZone: string;
  showOnEstimate: boolean;
  taxPct: string;
};

const EMPTY: Draft = {
  name: "",
  code: "",
  address1: "",
  address2: "",
  city: "",
  region: "",
  postalCode: "",
  country: "",
  phone: "",
  email: "",
  timeZone: DEFAULT_OFFICE_TIME_ZONE,
  showOnEstimate: false,
  taxPct: "0.0825",
};

function fromOffice(o: OfficeLocation): Draft {
  return {
    name: o.name,
    code: o.code ?? "",
    address1: o.address1,
    address2: o.address2,
    city: o.city,
    region: o.region,
    postalCode: o.postalCode,
    country: o.country,
    phone: o.phone,
    email: o.email ?? "",
    timeZone: o.timeZone || DEFAULT_OFFICE_TIME_ZONE,
    showOnEstimate: o.showOnEstimate,
    taxPct: String(o.taxPct ?? 0.0825),
  };
}

function codeOk(code: string) {
  const v = code.trim();
  return !v || /^[A-Za-z0-9-]{1,10}$/.test(v);
}

function emailOk(email: string) {
  const v = email.trim();
  return !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

/**
 * Company settings → Office locations. The list and the form share one screen.
 * Save is for the address form. Set main, archive, restore, and reorder save on their own.
 */
export function OfficeLocations() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["office-locations"], queryFn: () => listOfficeLocations() });
  const offices = q.data?.offices ?? [];
  const canEdit = Boolean(q.data?.canEdit);
  const [picked, setPicked] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const selectedId = picked === "new" ? null : (picked ?? offices[0]?.id ?? null);
  const selected = offices.find((o) => o.id === selectedId) ?? null;
  const baseline = picked === "new" || !selected ? EMPTY : fromOffice(selected);
  const values = draft ?? baseline;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(baseline);
  const valid = values.name.trim().length > 0 && codeOk(values.code) && emailOk(values.email);

  function refresh() {
    setDraft(null);
    setError(null);
    setActionError(null);
    return qc.invalidateQueries({ queryKey: ["office-locations"] });
  }

  function pick(next: number | "new") {
    if (dirty && !window.confirm(LEAVE_PROMPT)) return;
    setPicked(next);
    setDraft(null);
    setError(null);
    setActionError(null);
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft({ ...values, [key]: value });
  }

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: values.name,
        code: values.code.trim() ? values.code.trim() : null,
        address1: values.address1,
        address2: values.address2,
        city: values.city,
        region: values.region,
        postalCode: values.postalCode,
        country: values.country,
        phone: values.phone,
        email: values.email.trim() ? values.email.trim() : null,
        timeZone: values.timeZone,
        showOnEstimate: values.showOnEstimate,
        taxPct: Number(values.taxPct),
      };
      if (picked === "new" || !selected) return createOfficeLocation({ data: body });
      return updateOfficeLocation({ data: { id: selected.id, ...body } });
    },
    onSuccess: async (office) => {
      setPicked(office.id);
      await refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });

  const archive = useMutation({
    mutationFn: (id: number) => archiveOfficeLocation({ data: { id } }),
    onSuccess: () => void refresh(),
    onError: (err) => setActionError(err instanceof Error ? err.message : "Could not archive"),
  });
  const restore = useMutation({
    mutationFn: (id: number) => restoreOfficeLocation({ data: { id } }),
    onSuccess: () => void refresh(),
    onError: (err) => setActionError(err instanceof Error ? err.message : "Could not restore"),
  });
  const makeMain = useMutation({
    mutationFn: (id: number) => setMainOfficeLocation({ data: { id } }),
    onSuccess: () => void refresh(),
    onError: (err) => setActionError(err instanceof Error ? err.message : "Could not set the main office"),
  });
  const reorder = useMutation({
    mutationFn: (ids: number[]) => reorderOfficeLocations({ data: { ids } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["office-locations"] }),
  });

  function move(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= offices.length) return;
    const ids = offices.map((o) => o.id);
    const [item] = ids.splice(index, 1);
    ids.splice(next, 0, item!);
    reorder.mutate(ids);
  }

  const fields: [Exclude<keyof Draft, "showOnEstimate">, string][] = [
    ["name", "Name"],
    ["code", "Short code"],
    ["address1", "Address"],
    ["address2", "Address line 2"],
    ["city", "City"],
    ["region", "State or region"],
    ["postalCode", "Postal code"],
    ["country", "Country"],
    ["phone", "Main phone"],
    ["email", "Email"],
    ["taxPct", "Tax rate"],
  ];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" data-testid="office-locations">
      <StickySaveBar
        edge="inline"
        dirty={dirty}
        pending={save.isPending}
        valid={valid && canEdit}
        saveLabel={picked === "new" ? "Add office" : "Save office"}
        error={error}
        onSave={() => {
          if (canEdit && dirty) save.mutate();
        }}
        onDiscard={() => {
          setDraft(null);
          setError(null);
        }}
      />
      <div className="grid min-h-0 flex-1 gap-3 overflow-hidden lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Offices</p>
            <MutationStatus
              pending={reorder.isPending}
              error={reorder.isError}
              success={reorder.isSuccess}
              onRetry={() => reorder.reset()}
            />
            {canEdit ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => pick("new")}>
                Add
              </Button>
            ) : null}
          </div>
          {!canEdit ? (
            <p className="text-xs text-muted">You can view offices. An owner or admin can change them.</p>
          ) : null}
          <ul
            className="min-h-0 flex-1 overflow-y-auto rounded-sm border border-border max-lg:max-h-36"
            data-testid="office-locations-list"
          >
            {q.isPending ? <li className="px-2 py-2 text-sm text-muted">Loading…</li> : null}
            {!q.isPending && offices.length === 0 ? (
              <li className="px-2 py-2 text-sm text-muted">No offices yet.</li>
            ) : null}
            {offices.map((office, index) => (
              <li key={office.id} className="flex items-stretch border-b border-border last:border-b-0">
                <button
                  type="button"
                  onClick={() => pick(office.id)}
                  className={cn(
                    "min-w-0 flex-1 px-2 py-1.5 text-left text-sm",
                    office.id === selectedId && picked !== "new" && "bg-raised",
                    !office.active && "text-muted",
                  )}
                >
                  <span className="block truncate">{office.name}</span>
                  <span className="block truncate text-[11px] text-muted">
                    {[office.code, office.city, office.isMain ? "Main" : "", office.active ? "" : "Archived"]
                      .filter(Boolean)
                      .join(" · ") || "\u00a0"}
                  </span>
                  <span className="block truncate text-[11px] text-muted">
                    <OfficeClock timeZone={office.timeZone} />
                  </span>
                </button>
                {canEdit ? (
                  <span className="flex shrink-0 flex-col justify-center pr-1">
                    <button
                      type="button"
                      className="inline-flex min-h-8 min-w-8 items-center justify-center px-1 text-xs text-muted hover:text-fg disabled:opacity-30 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
                      aria-label={`Move ${office.name} up`}
                      disabled={index === 0 || reorder.isPending}
                      onClick={() => move(index, -1)}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      className="inline-flex min-h-8 min-w-8 items-center justify-center px-1 text-xs text-muted hover:text-fg disabled:opacity-30 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
                      aria-label={`Move ${office.name} down`}
                      disabled={index === offices.length - 1 || reorder.isPending}
                      onClick={() => move(index, 1)}
                    >
                      Down
                    </button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
        <form
          className="min-h-0 overflow-y-auto"
          data-testid="office-location-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (canEdit && dirty && valid) save.mutate();
          }}
        >
          <p className="text-sm font-medium">
            {picked === "new" ? "New office" : selected ? officeLabel(selected) : "Office"}
          </p>
          <div className="mt-2 grid gap-x-3 gap-y-1.5 sm:grid-cols-2">
            {fields.map(([key, label]) => (
              <div key={key}>
                <Label htmlFor={`office-${key}`} className="mb-0 text-xs">{label}</Label>
                <Input
                  id={`office-${key}`}
                  className="mt-0.5 h-8 py-0 text-xs"
                  value={values[key]}
                  disabled={!canEdit}
                  onChange={(e) => set(key, e.target.value)}
                />
              </div>
            ))}
            <TimeZoneSelect
              id="office-time-zone"
              value={values.timeZone}
              disabled={!canEdit}
              onChange={(zone) => set("timeZone", zone)}
            />
          </div>
          <label htmlFor="office-show-on-estimate" className="mt-2 inline-flex items-center gap-2 text-xs">
            <input
              id="office-show-on-estimate"
              type="checkbox"
              className="h-3.5 w-3.5"
              checked={values.showOnEstimate}
              disabled={!canEdit}
              onChange={(e) => set("showOnEstimate", e.target.checked)}
            />
            Show on estimate
          </label>
          {selected && canEdit ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={selected.isMain || !selected.active || makeMain.isPending}
                onClick={() => makeMain.mutate(selected.id)}
              >
                {selected.isMain ? "Main office" : "Set as main"}
              </Button>
              {selected.active ? (
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  disabled={archive.isPending}
                  onClick={() => archive.mutate(selected.id)}
                >
                  Archive
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate(selected.id)}
                >
                  Restore
                </Button>
              )}
              <MutationStatus
                pending={makeMain.isPending || archive.isPending || restore.isPending}
                error={false}
                success={!actionError && (makeMain.isSuccess || archive.isSuccess || restore.isSuccess)}
              />
              {actionError ? (
                <p role="alert" className="w-full text-sm text-danger" data-testid="office-action-error">
                  {actionError}
                </p>
              ) : null}
            </div>
          ) : null}
        </form>
      </div>
    </div>
  );
}
