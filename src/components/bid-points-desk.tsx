import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { PaneModal } from "@/components/ui/pane-frame";
import { Input, Label, Select } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { eachUploadChunk, uploadChunkCount } from "@/lib/file-b64";
import { putFileChunk, startFileUpload } from "@/lib/file-chunks";
import { SHELF_FILE_MAX_BYTES } from "@/lib/upload-limit";
import { useMyAccess } from "@/lib/use-access";
import {
  BUILD_TYPES,
  COLUMN_FIELDS,
  COLUMN_KEYS,
  CONTROLLED_PACKAGES,
  MARKINGS,
  PACKAGE_SOURCES,
  type BidPointsPreview,
  type BuildType,
  type ColumnMap,
  type Marking,
  type PackageDocuments,
  type PackageSourceId,
  type PointTree,
  canImportBidPoints,
  emptyColumnMap,
  formatCites,
} from "@/lib/bid-points-core";
import {
  finishBidPointsUpload,
  getBidPointsDesk,
  getBidPointsPreview,
  saveBidPointsMapping,
  startBidPointsBatch,
} from "@/lib/bid-points";

type StepId = "setup" | "upload" | "map" | "preview";

const STEPS: { id: StepId; label: string }[] = [
  { id: "setup", label: "Setup" },
  { id: "upload", label: "Upload" },
  { id: "map", label: "Map" },
  { id: "preview", label: "Preview" },
];

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

function sameMap(a: ColumnMap, b: ColumnMap): boolean {
  return COLUMN_KEYS.every((key) => a[key] === b[key]);
}

/** Opens the preview wizard. Hidden unless the role may import points. */
export function BidPointsLauncher({ jobNumber }: { jobNumber: string }) {
  const my = useMyAccess();
  const [open, setOpen] = useState(false);
  if (!canImportBidPoints({ role: my.role, isOwner: my.isOwner })) return null;
  return (
    <div className="mb-2 flex justify-end">
      <Button type="button" variant="secondary" data-testid="bid-points-open" onClick={() => setOpen(true)}>
        Import points
      </Button>
      {open ? <BidPointsDesk jobNumber={jobNumber} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function BidPointsDesk({ jobNumber, onClose }: { jobNumber: string; onClose: () => void }) {
  const desk = useQuery({ queryKey: ["bid-points-desk"], queryFn: () => getBidPointsDesk() });
  const [step, setStep] = useState<StepId>("setup");
  const [projectId, setProjectId] = useState<number | null>(null);
  const [marking, setMarking] = useState<Marking>("Internal");
  const [documents, setDocuments] = useState<PackageDocuments>({ points: true, equipment: false, specs: false, drawings: false });
  const [primary, setPrimary] = useState<PackageSourceId>("points");
  const [definitions, setDefinitions] = useState({ area: "", system: "", zone: "" });
  const [buildType, setBuildType] = useState<BuildType>("in-house");
  const [batchId, setBatchId] = useState<number | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [saved, setSaved] = useState<ColumnMap>(emptyColumnMap());
  const [draft, setDraft] = useState<ColumnMap>(emptyColumnMap());
  const [preview, setPreview] = useState<BidPointsPreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (projectId != null || !desk.data) return;
    const match = desk.data.drafts.find((row) => row.number === jobNumber);
    if (match) setProjectId(match.id);
  }, [desk.data, jobNumber, projectId]);

  const dirty = !sameMap(draft, saved);
  const primaryOk = (primary === "points" || primary === "equipment") && documents[primary];
  const setupReady =
    projectId != null &&
    marking === "Internal" &&
    (documents.points || documents.equipment) &&
    primaryOk &&
    definitions.area.trim() !== "" &&
    definitions.system.trim() !== "" &&
    definitions.zone.trim() !== "";

  const start = useMutation({
    mutationFn: () =>
      startBidPointsBatch({
        data: {
          projectId: projectId!,
          marking,
          documents,
          primary,
          definitions,
          buildType,
        },
      }),
    onSuccess: (row) => {
      setBatchId(row.batchId);
      setError(null);
      setStep("upload");
    },
    onError: (err) => setError(textOf(err)),
  });

  const save = useMutation({
    mutationFn: () => saveBidPointsMapping({ data: { batchId: batchId!, mapping: draft } }),
    onSuccess: (next) => {
      setSaved(next.mapping);
      setDraft(next.mapping);
      setPreview(next);
      setError(null);
    },
    onError: (err) => setError(textOf(err)),
  });

  function canOpen(id: StepId): boolean {
    if (id === "setup") return true;
    if (id === "upload") return batchId != null;
    if (id === "map") return headers.length > 0;
    return preview != null && !dirty;
  }

  async function upload(file: File) {
    if (batchId == null) return;
    setError(null);
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".xlsx") && !lower.endsWith(".csv")) {
      setError("Use a .xlsx or .csv file.");
      return;
    }
    if (!file.size) {
      setError("That file is empty.");
      return;
    }
    if (file.size > SHELF_FILE_MAX_BYTES) {
      setError("File is over 100 MB");
      return;
    }
    try {
      setBusy("Sending…");
      const total = uploadChunkCount(file.size);
      const started = await startFileUpload({
        data: {
          kind: "shelf",
          ref: String(batchId),
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          totalChunks: total,
        },
      });
      await eachUploadChunk(file, async ({ seq, base64 }) => {
        setBusy(`Sending ${seq + 1} of ${total}…`);
        await putFileChunk({ data: { id: started.id, seq, base64 } });
      });
      setBusy("Scanning…");
      const next = await finishBidPointsUpload({ data: { id: started.id } });
      setHeaders(next.headers);
      setSaved(next.mapping);
      setDraft(next.mapping);
      setPreview(next);
      setStep("map");
    } catch (err) {
      setError(textOf(err));
    } finally {
      setBusy(null);
    }
  }

  function setDocument(id: PackageSourceId, on: boolean) {
    if (id === "specs" || id === "drawings") return;
    const next = { ...documents, [id]: on };
    setDocuments(next);
    if (primary === id && !on) setPrimary(id === "points" ? "equipment" : "points");
  }

  return (
    <PaneModal className="fixed inset-0 z-[60] flex items-stretch justify-center bg-black/60 p-2 sm:p-3" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bid-points-title"
        data-testid="bid-points-dialog"
        className="flex h-full max-h-[calc(100dvh-1rem)] w-full max-w-3xl flex-col overflow-hidden rounded-md border border-border bg-bg"
      >
        <header className="shrink-0 space-y-2 border-b border-border px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <h2 id="bid-points-title" className="text-base font-semibold">
              Import points
            </h2>
            <Button type="button" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Points import steps">
            {STEPS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={step === item.id}
                data-testid={`bid-points-step-${item.id}`}
                disabled={!canOpen(item.id)}
                className={cn(
                  "h-11 rounded-sm px-3 text-sm font-medium disabled:opacity-40",
                  step === item.id ? "bg-raised text-fg" : "text-muted",
                )}
                onClick={() => setStep(item.id)}
              >
                {item.label}
              </button>
            ))}
            <span className="inline-flex h-11 items-center px-2 text-sm text-subtle">Commit — not available yet</span>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
          {error ? (
            <p role="alert" className="mb-3 text-sm text-danger">
              {error}
            </p>
          ) : null}
          {step === "setup" ? (
            <SetupStep
              drafts={desk.data?.drafts ?? []}
              loading={desk.isLoading}
              loadError={desk.isError ? textOf(desk.error) : null}
              projectId={projectId}
              onProject={setProjectId}
              marking={marking}
              onMarking={setMarking}
              documents={documents}
              onDocument={setDocument}
              primary={primary}
              onPrimary={setPrimary}
              definitions={definitions}
              onDefine={(key, value) => setDefinitions({ ...definitions, [key]: value })}
              buildType={buildType}
              onBuild={setBuildType}
            />
          ) : null}
          {step === "upload" ? (
            <div className="space-y-3" data-testid="bid-points-upload">
              <p className="text-sm text-muted">One .xlsx or .csv. It is scanned, then read. 100 MB max.</p>
              <label className="block text-sm font-medium" htmlFor="bid-points-file">
                Spreadsheet
                <input
                  id="bid-points-file"
                  type="file"
                  accept=".xlsx,.csv"
                  data-testid="bid-points-file"
                  disabled={busy != null}
                  className="mt-1 block h-11 w-full text-sm"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void upload(file);
                  }}
                />
              </label>
              {busy ? <p className="text-sm text-muted">{busy}</p> : null}
            </div>
          ) : null}
          {step === "map" ? (
            <div className="space-y-2" data-testid="bid-points-map">
              {preview?.remembered ? <p className="text-sm text-muted">Using your last column mapping.</p> : null}
              {COLUMN_FIELDS.map((field) => (
                <div key={field.key} className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-2">
                  <Label htmlFor={`bid-points-map-${field.key}`}>{field.label}</Label>
                  <Select
                    id={`bid-points-map-${field.key}`}
                    value={draft[field.key] == null ? "" : String(draft[field.key])}
                    onChange={(event) => {
                      const value = event.target.value;
                      setDraft({ ...draft, [field.key]: value === "" ? null : Number(value) });
                    }}
                  >
                    <option value="">—</option>
                    {headers.map((header, index) => (
                      <option key={`${header}-${index}`} value={index}>
                        {header}
                      </option>
                    ))}
                  </Select>
                </div>
              ))}
            </div>
          ) : null}
          {step === "preview" && preview ? <PreviewStep preview={preview} /> : null}
        </div>
        <footer className="shrink-0 space-y-2 border-t border-border px-3 py-2">
          {step === "map" ? (
            <StickySaveBar
              home="local"
              edge="inline"
              className="py-0"
              dirty={dirty}
              pending={save.isPending}
              valid={draft.tag != null && draft.area != null}
              saveLabel="Save mapping"
              onSave={() => save.mutate()}
              onDiscard={() => setDraft(saved)}
            />
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="secondary" disabled={step === "setup" || busy != null} onClick={() => setStep(step === "preview" ? "map" : step === "map" ? "upload" : "setup")}>
              Back
            </Button>
            {step === "setup" ? (
              <Button type="button" disabled={!setupReady || start.isPending} onClick={() => start.mutate()}>
                Continue
              </Button>
            ) : null}
            {step === "map" ? (
              <Button
                type="button"
                disabled={dirty || preview == null || batchId == null}
                onClick={() => {
                  if (batchId == null) return;
                  void getBidPointsPreview({ data: { batchId } })
                    .then((next) => {
                      setPreview(next);
                      setError(null);
                      setStep("preview");
                    })
                    .catch((err: unknown) => setError(textOf(err)));
                }}
              >
                Preview
              </Button>
            ) : null}
            {step === "upload" ? <span className="text-sm text-muted">{busy ?? "Choose one spreadsheet"}</span> : null}
            {step === "preview" ? <span className="text-sm text-muted">Preview only</span> : null}
          </div>
        </footer>
      </div>
    </PaneModal>
  );
}

function SetupStep(props: {
  drafts: { id: number; number: string; name: string }[];
  loading: boolean;
  loadError: string | null;
  projectId: number | null;
  onProject: (id: number) => void;
  marking: Marking;
  onMarking: (marking: Marking) => void;
  documents: PackageDocuments;
  onDocument: (id: PackageSourceId, on: boolean) => void;
  primary: PackageSourceId;
  onPrimary: (id: PackageSourceId) => void;
  definitions: { area: string; system: string; zone: string };
  onDefine: (key: "area" | "system" | "zone", value: string) => void;
  buildType: BuildType;
  onBuild: (value: BuildType) => void;
}) {
  return (
    <div className="space-y-4" data-testid="bid-points-setup">
      {props.loadError ? <p className="text-sm text-danger">{props.loadError}</p> : null}
      <div>
        <Label htmlFor="bid-points-estimate">Draft estimate</Label>
        <Select
          id="bid-points-estimate"
          data-testid="bid-points-estimate"
          value={props.projectId == null ? "" : String(props.projectId)}
          onChange={(event) => {
            if (event.target.value) props.onProject(Number(event.target.value));
          }}
        >
          <option value="">{props.loading ? "Loading drafts…" : "Pick a draft"}</option>
          {props.drafts.map((row) => (
            <option key={row.id} value={row.id}>
              {row.number}
              {row.name ? ` · ${row.name}` : ""}
            </option>
          ))}
        </Select>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Marking</legend>
        <div className="flex flex-wrap gap-1">
          {MARKINGS.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={props.marking === item}
              className={cn(
                "h-11 rounded-sm border border-border px-3 text-sm",
                props.marking === item ? "bg-raised text-fg" : "text-muted",
              )}
              onClick={() => props.onMarking(item)}
            >
              {item}
            </button>
          ))}
        </div>
        {props.marking !== "Internal" ? (
          <p role="alert" data-testid="bid-points-controlled" className="mt-2 text-sm text-danger">
            {CONTROLLED_PACKAGES}
          </p>
        ) : null}
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Documents in this package</legend>
        {PACKAGE_SOURCES.map((source) => (
          <label key={source.id} className="flex h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={source.enabled ? props.documents[source.id] : false}
              disabled={!source.enabled}
              onChange={(event) => props.onDocument(source.id, event.target.checked)}
            />
            <span className={source.enabled ? "" : "text-muted"}>{source.label}</span>
            {source.enabled ? null : <span className="text-muted">not available yet</span>}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Primary source</legend>
        {(["points", "equipment"] as const).map((id) => (
          <label key={id} className="flex h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="bid-points-primary"
              checked={props.primary === id}
              disabled={!props.documents[id]}
              onChange={() => props.onPrimary(id)}
            />
            {id === "points" ? "Points/I-O list" : "Equipment schedule"}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-2 sm:grid-cols-3">
        {(["area", "system", "zone"] as const).map((key) => (
          <div key={key}>
            <Label htmlFor={`bid-points-def-${key}`}>{key[0]!.toUpperCase() + key.slice(1)} means</Label>
            <Input
              id={`bid-points-def-${key}`}
              maxLength={240}
              value={props.definitions[key]}
              placeholder="For this package"
              onChange={(event) => props.onDefine(key, event.target.value)}
            />
          </div>
        ))}
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Build</legend>
        <div className="flex flex-wrap gap-1">
          {BUILD_TYPES.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={props.buildType === item}
              className={cn(
                "h-11 rounded-sm border border-border px-3 text-sm",
                props.buildType === item ? "bg-raised text-fg" : "text-muted",
              )}
              onClick={() => props.onBuild(item)}
            >
              {item}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function PreviewStep({ preview }: { preview: BidPointsPreview }) {
  const tree = preview.tree;
  return (
    <div className="space-y-3" data-testid="bid-points-preview">
      <p className="text-sm text-muted">Preview only. Nothing is written to the estimate or the Builder.</p>
      <p className="text-sm">
        {preview.setup.projectNumber} · {preview.setup.marking} · {preview.setup.buildType}
        {preview.filename ? ` · ${preview.filename}` : ""}
      </p>
      <p className="text-sm text-muted">
        Area: {tree.definitions.area} · System: {tree.definitions.system} · Zone: {tree.definitions.zone}
      </p>
      <p data-testid="bid-points-counts" className="text-sm font-medium">
        {tree.counts.areas} areas · {tree.counts.systems} systems · {tree.counts.zones} zones · {tree.counts.shells} shells · {tree.counts.points} points
      </p>
      <PointTreeView tree={tree} />
      <IssueList testId="bid-points-unmapped" title="Unmapped" issues={tree.unmapped} />
      <IssueList testId="bid-points-ambiguous" title="Ambiguous" issues={tree.ambiguous} />
    </div>
  );
}

function PointTreeView({ tree }: { tree: PointTree }) {
  if (!tree.areas.length) return <p className="text-sm text-muted">No rows landed in the tree.</p>;
  return (
    <div data-testid="bid-points-tree">
      {tree.areas.map((area) => (
        <details key={area.name} open className="border-b border-border">
          <summary className="flex h-11 cursor-pointer items-center gap-2">
            <span className="font-medium">{area.name}</span>
            <span className="text-sm text-muted">{area.systems.length} systems</span>
            <span className="text-sm text-muted">{formatCites(area.cites)}</span>
          </summary>
          {area.systems.map((system) => (
            <details key={system.name} className="ml-4 border-b border-border">
              <summary className="flex h-11 cursor-pointer items-center gap-2">
                <span>{system.name}</span>
                <span className="text-sm text-muted">{system.zones.length} zones</span>
                <span className="text-sm text-muted">{formatCites(system.cites)}</span>
              </summary>
              {system.zones.map((zone) => (
                <details key={zone.name} className="ml-4">
                  <summary className="flex h-11 cursor-pointer items-center gap-2">
                    <span>{zone.name}</span>
                    <span className="text-sm text-muted">{zone.shells.length} shells</span>
                    <span className="text-sm text-muted">{formatCites(zone.cites)}</span>
                  </summary>
                  {zone.shells.map((shell) => (
                    <div key={shell.name} className="ml-4 py-1">
                      <p className="text-sm font-medium">
                        {shell.name} <span className="font-normal text-muted">{formatCites(shell.cites)}</span>
                      </p>
                      <ul>
                        {shell.points.map((point) => (
                          <li key={`${point.tag}-${point.cites[0]?.row ?? ""}`} className="flex h-11 items-center gap-2 text-sm">
                            <span className="font-medium">{point.tag}</span>
                            {point.pointType ? <span>{point.pointType}</span> : null}
                            {point.qty ? <span className="text-muted">qty {point.qty}</span> : null}
                            {point.description ? <span className="min-w-0 truncate text-muted">{point.description}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </details>
              ))}
            </details>
          ))}
        </details>
      ))}
    </div>
  );
}

function IssueList({ testId, title, issues }: { testId: string; title: string; issues: PointTree["unmapped"] }) {
  return (
    <section data-testid={testId}>
      <h3 className="text-sm font-medium">
        {title} ({issues.length})
      </h3>
      {issues.length ? (
        <ul className="mt-1 space-y-1">
          {issues.slice(0, 40).map((issue) => (
            <li key={`${issue.sheet}-${issue.row}`} className="text-sm">
              {issue.sheet} row {issue.row}
              {issue.tag ? ` · ${issue.tag}` : ""} — {issue.reason}
            </li>
          ))}
          {issues.length > 40 ? <li className="text-sm text-muted">and {issues.length - 40} more</li> : null}
        </ul>
      ) : (
        <p className="text-sm text-muted">None.</p>
      )}
    </section>
  );
}
