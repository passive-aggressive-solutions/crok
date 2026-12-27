import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { getJob } from "@/lib/jobs";
import { letterheadChoiceAfterRemove } from "@/lib/letterhead-logos-core";
import { deleteLogo, listLogos, setDefaultLogo, uploadLogo } from "@/lib/logos";
import { printSettingsNote } from "@/lib/estimate-setup-core";
import { useCanEditEstimateSetup } from "@/lib/use-estimate-setup";
import { getPrintPrefs, setPrintPrefs } from "@/lib/print-prefs";
import { listTerms } from "@/lib/terms";
import { LAST_ESTIMATE_KEY, readStored } from "@/lib/legacy-keys";
import { AccreditationLibrary, EstimateAccreditation } from "@/components/accreditation-panel";
import { EstimateNumberSettings } from "@/components/estimate-number-settings";
import { DesktopBestBanner } from "@/components/desktop-best-banner";
import { ProposalPrintOptions } from "@/components/proposal-print-options";
import { PmHourDefaults } from "@/components/pm-hour-defaults";
import { StickySaveBar } from "@/components/save/sticky-save-bar";

export const Route = createFileRoute("/print-options")({ component: PrintOptionsPage });

type SettingsTab = "number" | "proposal" | "letterhead" | "accreditation" | "rates";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "number", label: "Numbering" },
  { id: "proposal", label: "Proposal" },
  { id: "letterhead", label: "Letterhead" },
  { id: "accreditation", label: "Accreditation" },
  { id: "rates", label: "Rates" },
];

function printSnap(v: {
  parts: boolean;
  notes: boolean;
  sigs: boolean;
  days: string;
  termsId: string;
  logoId: string;
}) {
  return [
    Number(v.parts),
    Number(v.notes),
    Number(v.sigs),
    String(parseDays(v.days)),
    v.termsId,
    v.logoId,
  ].join("\n");
}

function applyPrintSnap(
  snap: string,
  set: {
    setParts: (v: boolean) => void;
    setNotes: (v: boolean) => void;
    setSigs: (v: boolean) => void;
    setDays: (v: string) => void;
    setTermsId: (v: string) => void;
    setLogoId: (v: string) => void;
  },
) {
  const [parts, notes, sigs, days, termsId, logoId] = snap.split("\n");
  if (!snap) return;
  set.setParts(parts !== "0");
  set.setNotes(notes !== "0");
  set.setSigs(sigs !== "0");
  set.setDays(days || "30");
  set.setTermsId(termsId ?? "");
  set.setLogoId(logoId ?? "");
}

function parseDays(v: string) {
  const n = Number.parseInt(String(v).trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

function PrintOptionsPage() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<SettingsTab>("proposal");
  const [ref, setRef] = useState(() =>
    typeof window === "undefined" ? "" : (readStored(sessionStorage, LAST_ESTIMATE_KEY) ?? ""),
  );
  useEffect(() => {
    const stored = readStored(sessionStorage, LAST_ESTIMATE_KEY) ?? "";
    if (stored && stored !== ref) setRef(stored);
  }, []);
  const setup = useCanEditEstimateSetup();
  const prefsQ = useQuery({
    queryKey: ["print-prefs"],
    queryFn: () => getPrintPrefs(),
  });
  const jobQ = useQuery({
    queryKey: ["job", ref],
    queryFn: () => getJob({ data: { ref } }),
    enabled: Boolean(ref),
  });
  const job = jobQ.data;
  const prefs = prefsQ.data;
  const [parts, setParts] = useState(true);
  const [notes, setNotes] = useState(true);
  const [sigs, setSigs] = useState(true);
  const [days, setDays] = useState("30");
  const [termsId, setTermsId] = useState("");
  const [logoId, setLogoId] = useState("");
  const [savedSnap, setSavedSnap] = useState("");
  const termsQ = useQuery({
    queryKey: ["terms"],
    queryFn: () => listTerms(),
  });
  const logosQ = useQuery({
    queryKey: ["print-logos"],
    queryFn: () => listLogos(),
  });
  const docs = termsQ.data ?? [];
  const logos = logosQ.data ?? [];
  const ready = prefsQ.isSuccess && setup.ready;
  const canEdit = setup.canEdit;
  const hydrated = useRef(false);

  useEffect(() => {
    if (!prefs || hydrated.current) return;
    hydrated.current = true;
    const nextDays = String(prefs.printValidDays || 30);
    const nextTerms = prefs.termsId ? String(prefs.termsId) : "";
    const nextLogo = prefs.printLogoId ? String(prefs.printLogoId) : "";
    setParts(prefs.printShowParts !== false);
    setNotes(prefs.printShowNotes !== false);
    setSigs(prefs.printShowSigs !== false);
    setDays(nextDays);
    setTermsId(nextTerms);
    setLogoId(nextLogo);
    setSavedSnap(
      printSnap({
        parts: prefs.printShowParts !== false,
        notes: prefs.printShowNotes !== false,
        sigs: prefs.printShowSigs !== false,
        days: nextDays,
        termsId: nextTerms,
        logoId: nextLogo,
      }),
    );
  }, [prefs]);

  useEffect(() => {
    if (!hydrated.current || termsId) return;
    const def = docs.find((d) => d.isDefault);
    if (!def) return;
    const id = String(def.id);
    setTermsId(id);
    setSavedSnap((s) => {
      const rows = s.split("\n");
      if (rows.length < 6 || rows[4]) return s;
      rows[4] = id;
      return rows.join("\n");
    });
  }, [termsId, docs.length]);

  useEffect(() => {
    if (!hydrated.current || logoId) return;
    const def = logos.find((l) => l.isDefault) ?? logos[0];
    if (!def) return;
    const id = String(def.id);
    setLogoId(id);
    setSavedSnap((s) => {
      const rows = s.split("\n");
      if (rows.length < 6 || rows[5]) return s;
      rows[5] = id;
      return rows.join("\n");
    });
  }, [logoId, logos.length]);

  const dirty =
    canEdit &&
    printSnap({ parts, notes, sigs, days, termsId, logoId }) !== savedSnap;
  const canSave = dirty && ready;
  useAssistantPage({
    dirty: canSave,
    next: !logoId && logos.length ? "logo" : canSave ? "save" : null,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!prefs) throw new Error("Settings are still loading");
      const payload = {
        overheadPct: prefs.overheadPct,
        profitPct: prefs.profitPct,
        taxPct: prefs.taxPct,
        taxExempt: prefs.taxExempt,
        businessPct: prefs.businessPct,
        businessTabs: prefs.businessTabs,
        overheadMode: prefs.overheadMode,
        overheadAmount: prefs.overheadAmount,
        profitMode: prefs.profitMode,
        profitAmount: prefs.profitAmount,
        businessMode: prefs.businessMode,
        businessAmount: prefs.businessAmount,
        taxMaterial: prefs.taxMaterial,
        taxLabor: prefs.taxLabor,
        laborBasis: prefs.laborBasis,
        laborProfitPct: prefs.laborProfitPct,
        materialProfitPct: prefs.materialProfitPct,
        miscPct: prefs.miscPct,
        printShowParts: parts,
        printShowNotes: notes,
        printShowSigs: sigs,
        printValidDays: parseDays(days),
        termsId: termsId ? Number(termsId) : null,
        printLogoId: logoId ? Number(logoId) : null,
      };
      return setPrintPrefs({ data: payload });
    },
    onSuccess: (next) => {
      const f = {
        parts: next.printShowParts !== false,
        notes: next.printShowNotes !== false,
        sigs: next.printShowSigs !== false,
        days: String(next.printValidDays || 30),
        termsId: next.termsId ? String(next.termsId) : "",
        logoId: next.printLogoId ? String(next.printLogoId) : logoId,
      };
      setParts(f.parts);
      setNotes(f.notes);
      setSigs(f.sigs);
      setDays(f.days);
      setTermsId(f.termsId);
      setLogoId(f.logoId);
      setSavedSnap(printSnap(f));
      qc.setQueryData(["print-prefs"], next);
    },
  });
  const up = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      return uploadLogo({ data: fd });
    },
    onSuccess: (next) => {
      qc.setQueryData(["print-logos"], next);
      const last = next[next.length - 1];
      if (last) setLogoId(String(last.id));
    },
  });
  const makeDefault = useMutation({
    mutationFn: (id: number) => setDefaultLogo({ data: { id } }),
    onSuccess: (next) => qc.setQueryData(["print-logos"], next),
  });
  const remove = useMutation({
    mutationFn: (id: number) => deleteLogo({ data: { id } }),
    onSuccess: (next, removedId) => {
      qc.setQueryData(["print-logos"], next);
      setLogoId((current) => letterheadChoiceAfterRemove(current, current, removedId, next).current);
      setSavedSnap((snap) => {
        const rows = snap.split("\n");
        if (rows.length < 6) return snap;
        rows[5] = letterheadChoiceAfterRemove(rows[5] ?? "", rows[5] ?? "", removedId, next).saved;
        return rows.join("\n");
      });
    },
  });

  const printForm = (
    <form
      className="mt-4 w-full max-w-4xl"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSave || save.isPending) return;
        save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        help="po-save"
        dirty={canSave}
        pending={save.isPending}
        saveLabel="Save settings"
        error={save.isError ? (save.error instanceof Error ? save.error.message : "Save failed") : null}
        onSave={() => save.mutate()}
        onDiscard={() => applyPrintSnap(savedSnap, { setParts, setNotes, setSigs, setDays, setTermsId, setLogoId })}
      />
      <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" hidden={tab !== "proposal"}>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Proposal</p>
        <p className="settings-note mt-1 text-sm text-muted">What a new proposal prints. Overhead, profit, and tax are set on each estimate.</p>
        <fieldset disabled={!canEdit} className="mt-3 min-w-0 border-0 p-0 disabled:opacity-80">
          <div className="settings-check-row">
            <Check label="Show part numbers" checked={parts} onChange={setParts} />
            <Check label="Show notes" checked={notes} onChange={setNotes} />
            <Check label="Show signature lines" checked={sigs} onChange={setSigs} />
          </div>
          <div className="settings-fit-fields mt-3">
            <div className="min-w-0 max-w-full">
              <Label htmlFor="tnc">Terms & conditions</Label>
              <Select id="tnc" className="settings-fit-select" data-help="po-terms" value={termsId} onChange={(e) => setTermsId(e.target.value)}>
                <option value="">None</option>
                {docs.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.title}
                    {d.isDefault ? " (default)" : ""}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted">
                <Link to="/terms" className="inline-flex min-h-6 items-center underline-offset-4 hover:underline">
                  Edit T&C
                </Link>
              </p>
            </div>
            <div className="min-w-0 max-w-full">
              <Label htmlFor="valid-days">Valid days</Label>
              <Input
                id="valid-days"
                className="settings-fit-days"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />
            </div>
          </div>
        </fieldset>
        <ProposalPrintOptions />
      </section>
      <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0 disabled:opacity-80" hidden={tab !== "letterhead"}>
        <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" data-help="po-logos">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Letterhead logos</p>
          <p className="settings-note mt-1 text-sm text-muted">Pick the mark that prints on proposals.</p>
          <div className="letterhead-marks mt-4">
            {logos.map((logo) => (
              <div
                key={logo.id}
                className={cn(
                  "letterhead-mark overflow-hidden rounded-md border bg-bg p-1",
                  String(logo.id) === logoId ? "border-primary ring-1 ring-primary" : "border-border",
                )}
              >
                <button type="button" onClick={() => setLogoId(String(logo.id))} className="block w-full text-left">
                  <img src={logo.src} alt={logo.name} className="aspect-square w-full object-contain" />
                  <span className="mt-1 block truncate px-0.5 text-[10px] text-muted">
                    {logo.name}
                    {logo.isDefault ? " · default" : ""}
                  </span>
                </button>
                {canEdit ? (
                  <button
                    type="button"
                    className="mt-1 w-full rounded-sm px-0.5 py-0.5 text-left text-[10px] text-muted hover:text-danger"
                    aria-label={`Remove ${logo.name}`}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (!window.confirm(`Remove ${logo.name} from the letterhead?`)) return;
                      remove.mutate(logo.id);
                    }}
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) up.mutate(f);
                e.target.value = "";
              }}
            />
            <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()}>
              {up.isPending ? "Uploading…" : "Import logo"}
            </Button>
            {logoId ? (
              <Button type="button" variant="ghost" onClick={() => makeDefault.mutate(Number(logoId))}>
                Make default
              </Button>
            ) : null}
          </div>
          {up.isError ? (
            <p className="mt-2 text-sm text-danger">{up.error instanceof Error ? up.error.message : "Upload failed"}</p>
          ) : null}
          {remove.isError ? (
            <p className="mt-2 text-sm text-danger" role="alert">
              {remove.error instanceof Error ? remove.error.message : "Could not remove that logo"}
            </p>
          ) : null}
        </section>
      </fieldset>
    </form>
  );

  return (
    <AppShell>
      <DesktopBestBanner screen="print-options" />
      <div className="w-full max-w-4xl" data-testid="estimate-settings">
        <h1 className="font-display text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="settings-note mt-1 text-sm text-muted">
          Numbering, proposal, letterhead, and rates. Markup is on each estimate.{" "}
          {printSettingsNote(job ? { number: job.number, name: job.name } : null, canEdit)}
        </p>
        <div role="tablist" aria-label="Estimate settings" data-testid="estimate-settings-tabs" className="mt-4 flex flex-wrap gap-1 border-b border-border">
          {TABS.map((item) => {
            const selected = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`estimate-settings-tab-${item.id}`}
                aria-selected={selected}
                aria-controls={`estimate-settings-panel-${item.id}`}
                data-testid={`estimate-settings-tab-${item.id}`}
                onClick={() => setTab(item.id)}
                className={cn(
                  "-mb-px h-9 border-b-2 px-3 text-sm font-medium",
                  selected ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        {!ready ? <p className="mt-4 text-sm text-muted">Loading…</p> : null}
        <div id="estimate-settings-panel-number" role="tabpanel" aria-labelledby="estimate-settings-tab-number" hidden={!ready || tab !== "number"}>
          <EstimateNumberSettings />
        </div>
        <div hidden={!ready || (tab !== "proposal" && tab !== "letterhead")}>{printForm}</div>
        <div id="estimate-settings-panel-rates" role="tabpanel" aria-labelledby="estimate-settings-tab-rates" hidden={!ready || tab !== "rates"} className="mt-4">
          <PmHourDefaults canEdit={canEdit} />
        </div>
        <div id="estimate-settings-panel-accreditation" role="tabpanel" aria-labelledby="estimate-settings-tab-accreditation" hidden={!ready || tab !== "accreditation"} className="mt-4 space-y-4">
          {job ? (
            <EstimateAccreditation
              estimateRef={job.number}
              locked={job.status === "won" || (job.status === "estimate" && job.bidState !== "draft" && job.bidState != null)}
            />
          ) : null}
          <AccreditationLibrary />
        </div>
      </div>
    </AppShell>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-6 shrink-0 accent-primary"
      />
      {label}
    </label>
  );
}
