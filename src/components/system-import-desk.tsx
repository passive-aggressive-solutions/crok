import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { StepUpButton } from "@/components/step-up-button";
import { Button } from "@/components/ui/button";
import { ContextMenu, menuPointFromButton, menuRowHandlers, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { StatusDot, type StatusTone } from "@/components/ui/status-dot";
import { Tree } from "@/components/ui/tree";
import { useDiagnosticsWrite } from "@/components/diagnostics-mode";
import { cn } from "@/lib/cn";
import {
  addSampleSystemImport,
  addSystemImportFiles,
  analyzeSystemImport,
  approveSystemImportModel,
  approveSystemImportTask,
  buildSystemImportTasks,
  createSystemImport,
  getImportDesk,
  getImportDetail,
  queueSystemImportTask,
  saveImportAnswers,
} from "@/lib/system-import";
import {
  IMPORT_ACCEPT,
  IMPORT_FILE_MAX_BYTES,
  IMPORT_FILES_PER_CALL,
  INTERVIEW,
  SYSTEM_IMPORT_ACTION,
  type ImportDetail,
  type ImportSummary,
  type InterviewAnswers,
  type TaskRecordView,
} from "@/lib/system-import-shared";
import type { Branch } from "@/lib/ui/tree";

type Section = "files" | "interview" | "model" | "tasks";
type Leaf = { key: string; importId: string; section: Section; label: string; count: string };

const SECTIONS: { id: Section; label: string }[] = [
  { id: "files", label: "Files" },
  { id: "interview", label: "Interview" },
  { id: "model", label: "Business model" },
  { id: "tasks", label: "Task records" },
];

function errText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function countFor(row: ImportSummary, section: Section): string {
  if (section === "files") return row.fileCount + " files";
  if (section === "model") return row.modelVersion ? "v" + row.modelVersion + " " + row.modelStatus : "none yet";
  if (section === "tasks") return row.taskCount + " records";
  return "";
}

function riskTone(risk: string): StatusTone {
  if (risk === "high") return "danger";
  if (risk === "low") return "ok";
  return "warn";
}

function statusTone(status: string): StatusTone {
  if (status === "queued") return "ok";
  if (status === "approved") return "info";
  return "off";
}

/** Developer > Import. Bring in a business's own material, interview the owner, model it, and break it into coder tasks. */
export function SystemImportDesk() {
  const canWrite = useDiagnosticsWrite();
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["system-import-desk"], queryFn: () => getImportDesk() });
  const [picked, setPicked] = useState<{ importId: string; section: Section } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState<{ importId: string; sample: boolean } | null>(null);
  const [note, setNote] = useState("");

  const rows = desk.data?.imports ?? [];
  const tree = useMemo(() => {
    const roots: Branch<Leaf>[] = rows.map((row) => ({
      id: row.id,
      name: row.name + (row.synthetic ? " · sample" : ""),
      folders: [],
      leaves: SECTIONS.map((s) => ({ key: row.id + ":" + s.id, importId: row.id, section: s.id, label: s.label, count: countFor(row, s.id) })),
    }));
    return { roots, loose: [] as Leaf[] };
  }, [rows]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["system-import-desk"] });
    void qc.invalidateQueries({ queryKey: ["system-import"] });
  };

  const analyze = useMutation({
    mutationFn: (v: { id: string; engine: "local" | "rules" }) => analyzeSystemImport({ data: v }),
    onSuccess: (_d, v) => {
      setNote("");
      setPicked({ importId: v.id, section: "model" });
      refresh();
    },
    onError: (err) => setNote(errText(err, "Could not analyze.")),
  });

  function openFolderMenu(point: MenuPoint, importId: string) {
    const items: ContextMenuItem[] = [
      { id: "add", label: "Add files…", hidden: !canWrite, onSelect: () => setAdding({ importId, sample: false }) },
      { id: "sample", label: "Load the sample business…", hidden: !canWrite, onSelect: () => setAdding({ importId, sample: true }) },
      { id: "interview", label: "Open the interview", onSelect: () => setPicked({ importId, section: "interview" }) },
      { id: "analyze", label: "Analyze with the local model", hidden: !canWrite, onSelect: () => analyze.mutate({ id: importId, engine: "local" }) },
      { id: "tasks", label: "Open task records", onSelect: () => setPicked({ importId, section: "tasks" }) },
    ];
    setMenu({ x: point.clientX, y: point.clientY, items });
  }

  if (desk.isPending) return <p className="text-sm text-muted">Reading imports…</p>;
  if (desk.isError) return <p className="text-sm text-danger">{errText(desk.error, "Could not read imports.")}</p>;
  if (desk.data && !desk.data.ready) return <p className="text-sm text-muted">System import turns on when this change reaches production.</p>;

  return (
    <div className="flex flex-col gap-3" data-testid="system-import-desk">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          Bring in the spreadsheets, exports, and notes a business runs on today. The interview and the local model turn them into a business model, then into task records for the coder.
        </p>
        {canWrite ? (
          <Button type="button" size="sm" variant="secondary" className="w-fit" data-testid="system-import-new" onClick={() => setCreating(true)}>
            New import
          </Button>
        ) : (
          <span className="text-xs text-muted">Read only.</span>
        )}
      </div>
      {note ? <p className="text-sm text-danger" data-testid="system-import-note">{note}</p> : null}
      {analyze.isPending ? <p className="text-sm text-muted">Asking the local model…</p> : null}
      <div className="grid gap-3 lg:grid-cols-[minmax(14rem,20rem)_1fr]">
        <Tree
          label="System imports"
          testId="system-import-tree"
          roots={tree.roots}
          loose={tree.loose}
          leafId={(leaf) => leaf.key}
          leafLabel={(leaf) => leaf.label}
          empty="No imports yet."
          folderMoreTestId="system-import-folder-more"
          onFolderMenu={(point, branch) => openFolderMenu(point, branch.id)}
          onActivateLeaf={(leaf) => setPicked({ importId: leaf.importId, section: leaf.section })}
          renderLeaf={(leaf) => (
            <button
              type="button"
              className={cn(
                "flex w-full items-center justify-between gap-2 text-left text-sm",
                picked?.importId === leaf.importId && picked.section === leaf.section ? "font-semibold text-fg" : "text-muted",
              )}
              onClick={() => setPicked({ importId: leaf.importId, section: leaf.section })}
            >
              <span>{leaf.label}</span>
              <span className="text-xs text-muted">{leaf.count}</span>
            </button>
          )}
        />
        <div className="min-w-0">
          {picked ? (
            <ImportPanel
              key={picked.importId}
              importId={picked.importId}
              section={picked.section}
              canWrite={canWrite}
              onAdd={(sample) => setAdding({ importId: picked.importId, sample })}
              onAnalyze={(engine) => analyze.mutate({ id: picked.importId, engine })}
              analyzing={analyze.isPending}
              onChanged={refresh}
            />
          ) : (
            <p className="text-sm text-muted">Pick a part of an import on the left.</p>
          )}
        </div>
      </div>
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="system-import-menu" onClose={() => setMenu(null)} /> : null}
      {creating ? (
        <NewImportDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setPicked({ importId: id, section: "files" });
            refresh();
          }}
        />
      ) : null}
      {adding ? (
        <AddFilesDialog
          importId={adding.importId}
          sample={adding.sample}
          onClose={() => setAdding(null)}
          onDone={() => {
            const id = adding.importId;
            setAdding(null);
            setPicked({ importId: id, section: "files" });
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function NewImportDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () => createSystemImport({ data: { name } }),
    onSuccess: (row) => onCreated(row.id),
    onError: (err) => setError(errText(err, "Could not create the import.")),
  });
  return (
    <Dialog label="New import" onClose={onClose}>
      <p className="font-semibold">New import</p>
      <Label className="w-fit" htmlFor="system-import-name">Business or system name</Label>
      <Input id="system-import-name" className="w-64" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} data-testid="system-import-name" />
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <Button type="button" size="sm" className="w-fit" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()} data-testid="system-import-create">
        Create
      </Button>
    </Dialog>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      resolve(raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw);
    };
    reader.onerror = () => reject(new Error("Could not read " + file.name + "."));
    reader.readAsDataURL(file);
  });
}

/** Upload or load the sample. Both are a major import: the passkey (or the default method) confirms first. */
function AddFilesDialog({ importId, sample, onClose, onDone }: { importId: string; sample: boolean; onClose: () => void; onDone: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const label = sample ? "Load the sample business" : "Import " + (files.length || "") + " file" + (files.length === 1 ? "" : "s");
  async function run(grantId: string) {
    setBusy(true);
    setError("");
    try {
      if (sample) {
        await addSampleSystemImport({ data: { id: importId, grantId } });
      } else {
        const payload = await Promise.all(files.map(async (f) => ({ filename: f.name, b64: await readBase64(f) })));
        await addSystemImportFiles({ data: { id: importId, files: payload, grantId } });
      }
      onDone();
    } catch (err) {
      setError(errText(err, "Could not import."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog label={label} onClose={onClose}>
      <p className="font-semibold">{sample ? "Sample business" : "Add files"}</p>
      {sample ? (
        <p className="w-72 text-sm text-muted">A made-up mobile pet grooming business: a price sheet, two exports, notes, and filled-in interview answers. Nothing in it is real.</p>
      ) : (
        <>
          <p className="w-72 text-sm text-muted">Spreadsheets, CSV exports, and text notes. Each file is virus-scanned before it is stored. Up to {IMPORT_FILES_PER_CALL} files, 10 MB each.</p>
          <Input
            className="w-fit"
            type="file"
            multiple
            accept={IMPORT_ACCEPT}
            data-testid="system-import-files"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              const big = picked.find((f) => f.size > IMPORT_FILE_MAX_BYTES);
              if (big) {
                setError(big.name + " is over 10 MB.");
                setFiles([]);
                return;
              }
              if (picked.length > IMPORT_FILES_PER_CALL) {
                setError("Pick at most " + IMPORT_FILES_PER_CALL + " files.");
                setFiles([]);
                return;
              }
              setError("");
              setFiles(picked);
            }}
          />
        </>
      )}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <StepUpButton
        label={label}
        action={SYSTEM_IMPORT_ACTION}
        scope={importId}
        idPrefix="system-import"
        ready={sample || files.length > 0}
        busy={busy}
        onGranted={(grantId) => void run(grantId)}
      />
    </Dialog>
  );
}

function ImportPanel({
  importId,
  section,
  canWrite,
  onAdd,
  onAnalyze,
  analyzing,
  onChanged,
}: {
  importId: string;
  section: Section;
  canWrite: boolean;
  onAdd: (sample: boolean) => void;
  onAnalyze: (engine: "local" | "rules") => void;
  analyzing: boolean;
  onChanged: () => void;
}) {
  const detail = useQuery({ queryKey: ["system-import", importId], queryFn: () => getImportDetail({ data: { id: importId } }) });
  if (detail.isPending) return <p className="text-sm text-muted">Reading this import…</p>;
  if (detail.isError) return <p className="text-sm text-danger">{errText(detail.error, "Could not read this import.")}</p>;
  const d = detail.data;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-3" data-testid={"system-import-" + section}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-display text-base font-semibold tracking-tight">{d.name}</p>
        <span className="text-xs text-muted">{d.synthetic ? "Sample data · " : ""}{d.status}</span>
      </div>
      {section === "files" ? <FilesPanel d={d} canWrite={canWrite} onAdd={onAdd} /> : null}
      {section === "interview" ? <InterviewPanel d={d} canWrite={canWrite} onSaved={onChanged} /> : null}
      {section === "model" ? <ModelPanel d={d} canWrite={canWrite} onAnalyze={onAnalyze} analyzing={analyzing} onChanged={onChanged} /> : null}
      {section === "tasks" ? <TasksPanel d={d} canWrite={canWrite} onChanged={onChanged} /> : null}
      {d.events.length ? (
        <details className="text-xs text-muted">
          <summary>History</summary>
          <ul className="mt-1 grid gap-0.5">
            {d.events.map((e, i) => (
              <li key={i}>{e.at.slice(0, 16).replace("T", " ")} · {e.detail || e.kind}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function FilesPanel({ d, canWrite, onAdd }: { d: ImportDetail; canWrite: boolean; onAdd: (sample: boolean) => void }) {
  return (
    <div className="flex flex-col gap-2">
      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" className="w-fit" onClick={() => onAdd(false)} data-testid="system-import-add">Add files…</Button>
          <Button type="button" size="sm" variant="ghost" className="w-fit" onClick={() => onAdd(true)} data-testid="system-import-sample">Load the sample business…</Button>
        </div>
      ) : null}
      {d.files.length ? (
        <table className="w-fit border-collapse text-sm">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-[0.16em] text-muted">
              <th className="pr-4 font-medium">File</th>
              <th className="pr-4 font-medium">Kind</th>
              <th className="pr-4 font-medium">Size</th>
              <th className="font-medium">Scan</th>
            </tr>
          </thead>
          <tbody>
            {d.files.map((f) => (
              <tr key={f.id}>
                <td className="pr-4">{f.filename}</td>
                <td className="pr-4 text-muted">{f.kind}</td>
                <td className="pr-4 text-muted">{Math.max(1, Math.round(f.byteSize / 1024))} KB</td>
                <td><StatusDot tone="ok" label="Scanned clean" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-sm text-muted">No files yet.</p>
      )}
    </div>
  );
}

function InterviewPanel({ d, canWrite, onSaved }: { d: ImportDetail; canWrite: boolean; onSaved: () => void }) {
  const [answers, setAnswers] = useState<InterviewAnswers>(d.answers);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setAnswers(d.answers), [d.answers]);
  const dirty = INTERVIEW.some((q) => (answers[q.id] ?? "") !== (d.answers[q.id] ?? ""));
  const save = useMutation({
    mutationFn: () => saveImportAnswers({ data: { id: d.id, answers } }),
    onSuccess: () => {
      setError(null);
      onSaved();
    },
    onError: (err) => setError(errText(err, "Could not save.")),
  });
  return (
    <div className="flex flex-col gap-3">
      {INTERVIEW.map((q) => (
        <div key={q.id} className="flex flex-col gap-1">
          <Label htmlFor={"import-q-" + q.id} className="w-fit">{q.label}</Label>
          <span className="text-xs text-muted">{q.hint}</span>
          {q.lines ? (
            <Textarea
              id={"import-q-" + q.id}
              className="w-full max-w-xl"
              rows={4}
              readOnly={!canWrite}
              value={answers[q.id] ?? ""}
              onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
            />
          ) : (
            <Input
              id={"import-q-" + q.id}
              className="w-full max-w-xl"
              readOnly={!canWrite}
              value={answers[q.id] ?? ""}
              onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
            />
          )}
        </div>
      ))}
      {canWrite ? (
        <StickySaveBar
          home="local"
          edge="inline"
          dirty={dirty}
          pending={save.isPending}
          error={error}
          onSave={() => save.mutate()}
          onDiscard={() => setAnswers(d.answers)}
        />
      ) : null}
    </div>
  );
}

function ModelPanel({
  d,
  canWrite,
  onAnalyze,
  analyzing,
  onChanged,
}: {
  d: ImportDetail;
  canWrite: boolean;
  onAnalyze: (engine: "local" | "rules") => void;
  analyzing: boolean;
  onChanged: () => void;
}) {
  const [error, setError] = useState("");
  const approve = useMutation({
    mutationFn: (modelId: string) => approveSystemImportModel({ data: { id: d.id, modelId } }),
    onSuccess: () => onChanged(),
    onError: (err) => setError(errText(err, "Could not approve.")),
  });
  const m = d.model;
  return (
    <div className="flex flex-col gap-3">
      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" className="w-fit" disabled={analyzing} onClick={() => onAnalyze("local")} data-testid="system-import-analyze">
            Analyze with the local model
          </Button>
          <Button type="button" size="sm" variant="ghost" className="w-fit" disabled={analyzing} onClick={() => onAnalyze("rules")}>
            Rules analysis only
          </Button>
          {m && m.status !== "approved" ? (
            <Button type="button" size="sm" className="w-fit" disabled={approve.isPending} onClick={() => approve.mutate(m.id)} data-testid="system-import-approve-model">
              Approve model v{m.version}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {!m ? <p className="text-sm text-muted">No model yet. Add files, answer the interview, then analyze.</p> : (
        <>
          <p className="text-xs text-muted" data-testid="system-import-model-source">
            Version {m.version} · {m.status} · {m.source === "local-model" ? "local model " + m.modelName : "rules analysis"} · autonomy {m.model.autonomyLevel}
          </p>
          {m.note ? <p className="text-xs text-warn">{m.note}</p> : null}
          {m.model.business.summary ? <p className="text-sm">{m.model.business.summary}</p> : null}
          <ModelBlock title={"Entities (" + m.model.entities.length + ")"}>
            {m.model.entities.map((e) => (
              <li key={e.id}>
                <span className="font-semibold">{e.name}</span>
                <span className="text-muted"> · {e.fields.map((f) => f.name + " (" + f.type + ")").join(", ") || "no fields yet"}</span>
              </li>
            ))}
          </ModelBlock>
          <ModelBlock title={"Workflows (" + m.model.workflows.length + ")"}>
            {m.model.workflows.map((w) => (
              <li key={w.id}>
                <span className="font-semibold">{w.name}</span>
                <span className="text-muted"> · {w.steps.map((s) => s.name + (s.role ? " [" + s.role + "]" : "")).join(" → ")}</span>
              </li>
            ))}
          </ModelBlock>
          <ModelBlock title={"Roles (" + m.model.roles.length + ")"}>
            {m.model.roles.map((r) => (
              <li key={r.id}><span className="font-semibold">{r.name}</span><span className="text-muted"> · {r.duties.join(", ")}</span></li>
            ))}
          </ModelBlock>
          <ModelBlock title={"Calculations (" + m.model.calculations.length + ")"}>
            {m.model.calculations.map((c) => (
              <li key={c.id}><span className="font-semibold">{c.name}</span><span className="text-muted"> = {c.expression}{c.source ? " · " + c.source : ""}</span></li>
            ))}
          </ModelBlock>
          {m.model.openQuestions.length ? (
            <ModelBlock title="Open questions">
              {m.model.openQuestions.map((q, i) => <li key={i} className="text-muted">{q}</li>)}
            </ModelBlock>
          ) : null}
        </>
      )}
    </div>
  );
}

function ModelBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">{title}</p>
      <ul className="mt-1 grid gap-0.5 text-sm">{children}</ul>
    </div>
  );
}

function TasksPanel({ d, canWrite, onChanged }: { d: ImportDetail; canWrite: boolean; onChanged: () => void }) {
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const build = useMutation({
    mutationFn: () => buildSystemImportTasks({ data: { id: d.id } }),
    onSuccess: () => {
      setError("");
      onChanged();
    },
    onError: (err) => setError(errText(err, "Could not build task records.")),
  });
  const approve = useMutation({
    mutationFn: (taskId: string) => approveSystemImportTask({ data: { taskId } }),
    onSuccess: () => onChanged(),
    onError: (err) => setError(errText(err, "Could not approve.")),
  });
  const queue = useMutation({
    mutationFn: (taskId: string) => queueSystemImportTask({ data: { taskId, tier: "fast" } }),
    onSuccess: () => onChanged(),
    onError: (err) => setError(errText(err, "Could not send to the coder.")),
  });
  function taskMenu(point: MenuPoint, t: TaskRecordView) {
    setMenu({
      x: point.clientX,
      y: point.clientY,
      items: [
        { id: "details", label: open === t.id ? "Hide details" : "Show details", onSelect: () => setOpen(open === t.id ? null : t.id) },
        { id: "approve", label: "Approve", hidden: !canWrite || t.status !== "draft", onSelect: () => approve.mutate(t.id) },
        { id: "queue", label: "Send to the coder", hidden: !canWrite || t.status !== "approved", onSelect: () => queue.mutate(t.id) },
      ],
    });
  }
  const modelApproved = d.model?.status === "approved";
  return (
    <div className="flex flex-col gap-2">
      {canWrite ? (
        <Button type="button" size="sm" variant="secondary" className="w-fit" disabled={!modelApproved || build.isPending} onClick={() => build.mutate()} data-testid="system-import-build-tasks">
          {d.tasks.length ? "Rebuild task records" : "Build task records"}
        </Button>
      ) : null}
      {!modelApproved ? <p className="text-xs text-muted">Approve the business model first.</p> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {d.tasks.map((t) => (
        <div key={t.id} className="rounded-sm border border-border px-2 py-1.5" {...menuRowHandlers((p) => taskMenu(p, t))} tabIndex={0} data-testid="system-import-task">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">{t.seq}.</span>
            <button type="button" className="text-left text-sm font-semibold" onClick={() => setOpen(open === t.id ? null : t.id)}>{t.title}</button>
            <StatusDot tone={riskTone(t.risk)} label={"Risk " + t.risk} />
            <span className="text-xs text-muted">{t.risk} risk · {t.autonomyCategory}{t.approvalRequired ? " · approval required" : ""}</span>
            <StatusDot tone={statusTone(t.status)} label={t.status} />
            <span className="text-xs">{t.status}{t.coderJobId ? " · job " + t.coderJobId.slice(0, 8) : ""}</span>
            <button type="button" aria-label="Task actions" className="ml-auto px-1 text-muted hover:text-fg" onClick={(e) => taskMenu(menuPointFromButton(e), t)}>…</button>
          </div>
          {open === t.id ? (
            <div className="mt-1 grid gap-1 text-sm">
              <p>{t.goal}</p>
              <p className="text-xs text-muted">Only under: {t.fileAreas.join(", ")}</p>
              <ul className="list-disc pl-5 text-xs">{t.acceptance.map((a, i) => <li key={i}>{a}</li>)}</ul>
              {t.dependsOn.length ? <p className="text-xs text-muted">Builds on: {t.dependsOn.join(", ")}</p> : null}
            </div>
          ) : null}
        </div>
      ))}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="system-import-task-menu" onClose={() => setMenu(null)} /> : null}
    </div>
  );
}
