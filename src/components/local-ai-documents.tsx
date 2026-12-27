import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SaveStatus } from "@/components/save/save-status";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import {
  deleteAiDocument,
  deleteAiFolder,
  getAiLibrary,
  indexAiDocument,
  saveAiClearance,
  saveAiControlled,
  saveAiDrawings,
  saveAiFolder,
  saveAiIndexing,
  describeAiDrawing,
} from "@/lib/ai-docs";
import { FIPS_NOTE } from "@/lib/ai-docs-core";

const LABELS = [
  ["public", "Public"],
  ["internal", "Internal"],
  ["cui", "CUI"],
  ["cui_sp_expt", "CUI//SP-EXPT"],
  ["ear", "EAR"],
  ["itar", "ITAR"],
] as const;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function LocalAiDocuments() {
  const qc = useQueryClient();
  const lib = useQuery({ queryKey: ["ai-library"], queryFn: () => getAiLibrary() });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["ai-library"] });
  if (lib.isPending) return <p className="mt-3 text-sm text-muted">Loading documents…</p>;
  if (lib.isError || !lib.data) return <p className="mt-3 text-sm text-danger">{(lib.error as Error)?.message ?? "Could not load documents."}</p>;
  const data = lib.data;
  return (
    <div data-testid="ai-documents" className="mt-3 min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
      <p className="max-w-2xl text-xs text-muted">
        Index a folder, then ask in Chat. Answers cite the file and page. People only see documents their shop and clearance allow.
        Controlled labels stay off until you turn them on. Drawing descriptions are off until you turn them on here and on the folder.
        Each described page is one call to the local vision model. {FIPS_NOTE}
      </p>
      <div className="flex flex-wrap gap-4">
        <Toggle
          label="Index this shop"
          saved={data.settings.indexingEnabled}
          onSave={async (enabled) => {
            await saveAiIndexing({ data: { enabled } });
            refresh();
          }}
        />
        <Toggle
          label="Allow CUI and ITAR"
          saved={data.settings.controlledIndexing}
          onSave={async (enabled) => {
            await saveAiControlled({ data: { enabled } });
            refresh();
          }}
        />
        <Toggle
          label="Describe drawings"
          saved={data.settings.drawingsEnabled}
          onSave={async (enabled) => {
            await saveAiDrawings({ data: { enabled } });
            refresh();
          }}
        />
      </div>
      <DrawingQueue drawings={data.drawings} enabled={data.settings.drawingsEnabled} onDone={refresh} />
      <FolderForm onSaved={refresh} />
      <ul className="divide-y divide-border text-sm">
        {data.folders.map((folder) => (
          <li key={folder.id} className="flex items-center justify-between gap-2 py-2">
            <span>
              {folder.path || "Shop"}{" "}
              <span className="text-xs text-muted">
                {labelName(folder.classification)}
                {folder.indexed ? "" : " · not indexed"}
                {folder.drawingsEnabled ? " · drawings" : ""}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                void deleteAiFolder({ data: { path: folder.path } }).then(refresh);
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <PersonForm people={data.people} onSaved={refresh} />
      <IndexForm folders={data.folders.filter((folder) => folder.indexed)} onSaved={refresh} />
      <ul className="divide-y divide-border text-sm">
        {data.documents.map((doc) => (
          <li key={doc.id} className="flex items-center justify-between gap-2 py-2">
            <span>
              {doc.filename}{" "}
              <span className="text-xs text-muted">
                {labelName(doc.classification)} · {doc.status}
                {doc.folderPath ? ` · ${doc.folderPath}` : ""}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                void deleteAiDocument({ data: { id: doc.id } }).then(refresh);
              }}
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
      {data.documents.length === 0 ? <p className="text-sm text-muted">No documents indexed yet.</p> : null}
    </div>
  );
}

function labelName(id: string): string {
  return LABELS.find((row) => row[0] === id)?.[1] ?? id;
}

function Toggle({ label, saved, onSave }: { label: string; saved: boolean; onSave: (value: boolean) => Promise<void> }) {
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const auto = useAutoSave({ value, saved, mode: "instant", onSave });
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" checked={value} onChange={(e) => setValue(e.target.checked)} />
      {label}
      <SaveStatus status={auto.status} onRetry={auto.retry} />
    </label>
  );
}

function DrawingQueue({
  drawings,
  enabled,
  onDone,
}: {
  drawings: { queued: number; done: number; failed: number; lastError: string };
  enabled: boolean;
  onDone: () => void;
}) {
  const [modelId, setModelId] = useState("qwen3-vl:30b-a3b-instruct");
  const [last, setLast] = useState("");
  const run = useMutation({
    mutationFn: () => describeAiDrawing({ data: { modelId: modelId.trim() } }),
    onSuccess: (row) => {
      setLast(`${row.filename} page ${row.page} took ${(row.elapsedMs / 1000).toFixed(1)} s on the local GPU.`);
      onDone();
    },
  });
  return (
    <div className="max-w-2xl space-y-2 text-sm">
      <p className="text-xs text-muted">
        Queued {drawings.queued}. Done {drawings.done}. Failed {drawings.failed}. Describe drawings sends one page image to the vision model.
        That is one GPU call. The time below is that call, not an estimate. Up to 20 low-text pages are queued from one file.
        {!enabled ? " The shop switch is off, so new pages are not queued." : ""}
      </p>
      {drawings.lastError ? <p className="text-xs text-danger">{drawings.lastError}</p> : null}
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="ai-vision-model">Vision model</Label>
          <Input id="ai-vision-model" value={modelId} onChange={(e) => setModelId(e.target.value)} />
        </div>
        <Button type="button" size="sm" disabled={!modelId.trim() || run.isPending || drawings.queued === 0} onClick={() => run.mutate()}>
          Describe one page
        </Button>
      </div>
      {last ? <p className="text-xs text-muted">{last}</p> : null}
      {run.isError ? <p className="text-xs text-danger">{(run.error as Error).message}</p> : null}
    </div>
  );
}

function FolderForm({ onSaved }: { onSaved: () => void }) {
  const blank = { path: "", classification: "internal", indexed: true, drawingsEnabled: false };
  const [form, setForm] = useState(blank);
  const save = useMutation({
    mutationFn: () => saveAiFolder({ data: form }),
    onSuccess: () => {
      setForm(blank);
      onSaved();
    },
  });
  const dirty = form.path !== "" || form.classification !== "internal" || form.indexed !== true || form.drawingsEnabled;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && form.path.trim()) save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        dirty={dirty}
        valid={form.path.trim().length > 0}
        pending={save.isPending}
        error={save.isError ? (save.error as Error).message : null}
        saveLabel="Save folder"
        onSave={() => save.mutate()}
        onDiscard={() => setForm(blank)}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <Label htmlFor="ai-folder-path">Folder</Label>
          <Input id="ai-folder-path" value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} placeholder="Jobs/Safety" />
        </div>
        <div>
          <Label htmlFor="ai-folder-label">Classification</Label>
          <Select id="ai-folder-label" value={form.classification} onChange={(e) => setForm({ ...form, classification: e.target.value })}>
            {LABELS.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </Select>
        </div>
        <label className="flex min-h-11 items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={form.indexed} onChange={(e) => setForm({ ...form, indexed: e.target.checked })} />
          Indexed
        </label>
        <label className="flex min-h-11 items-end gap-2 pb-2 text-sm">
          <input
            type="checkbox"
            checked={form.drawingsEnabled}
            onChange={(e) => setForm({ ...form, drawingsEnabled: e.target.checked })}
          />
          Describe drawings
        </label>
      </div>
    </form>
  );
}

function PersonForm({
  people,
  onSaved,
}: {
  people: { userId: string; name: string; usPerson: boolean; cuiCleared: boolean; earEccns: string[] }[];
  onSaved: () => void;
}) {
  const [userId, setUserId] = useState(people[0]?.userId ?? "");
  const person = people.find((row) => row.userId === userId) ?? people[0];
  const baseline = {
    usPerson: Boolean(person?.usPerson),
    cuiCleared: Boolean(person?.cuiCleared),
    ear: (person?.earEccns ?? []).join(", "),
  };
  const [form, setForm] = useState(baseline);
  useEffect(() => {
    setUserId((cur) => (people.some((row) => row.userId === cur) ? cur : (people[0]?.userId ?? "")));
  }, [people]);
  const earKey = person?.earEccns.join(",") ?? "";
  useEffect(() => {
    setForm({
      usPerson: Boolean(person?.usPerson),
      cuiCleared: Boolean(person?.cuiCleared),
      ear: earKey,
    });
  }, [person?.userId, person?.usPerson, person?.cuiCleared, earKey]);
  const save = useMutation({
    mutationFn: () =>
      saveAiClearance({
        data: {
          userId: person?.userId ?? userId,
          usPerson: form.usPerson,
          cuiCleared: form.cuiCleared,
          earEccns: form.ear.split(",").map((part) => part.trim()).filter(Boolean),
        },
      }),
    onSuccess: onSaved,
  });
  const dirty = form.usPerson !== baseline.usPerson || form.cuiCleared !== baseline.cuiCleared || form.ear !== baseline.ear;
  if (!person) return <p className="text-sm text-muted">No people in this shop yet.</p>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        dirty={dirty}
        pending={save.isPending}
        error={save.isError ? (save.error as Error).message : null}
        saveLabel="Save clearance"
        onSave={() => save.mutate()}
        onDiscard={() => setForm(baseline)}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <Label htmlFor="ai-person">Person</Label>
          <Select
            id="ai-person"
            value={person.userId}
            onChange={(e) => {
              if (dirty && !window.confirm("You have unsaved changes. Leave without saving?")) return;
              setUserId(e.target.value);
            }}
          >
            {people.map((row) => (
              <option key={row.userId} value={row.userId}>{row.name}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="ai-eccn">EAR ECCNs</Label>
          <Input id="ai-eccn" value={form.ear} onChange={(e) => setForm({ ...form, ear: e.target.value })} placeholder="9A610" />
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={form.usPerson} onChange={(e) => setForm({ ...form, usPerson: e.target.checked })} />
          US person (owner only)
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={form.cuiCleared} onChange={(e) => setForm({ ...form, cuiCleared: e.target.checked })} />
          Cleared for CUI
        </label>
      </div>
    </form>
  );
}

function IndexForm({ folders, onSaved }: { folders: { path: string; classification: string }[]; onSaved: () => void }) {
  const [folderPath, setFolderPath] = useState(folders[0]?.path ?? "");
  const [classification, setClassification] = useState("");
  const [eccn, setEccn] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const index = useMutation({
    mutationFn: indexAiDocument,
    onSuccess: (res) => {
      setNote(res.status === "indexed" ? "Indexed." : `Not indexed (${res.status}).`);
      onSaved();
    },
  });
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <Label htmlFor="ai-index-folder">Index into</Label>
          <Select id="ai-index-folder" value={folderPath} onChange={(e) => setFolderPath(e.target.value)}>
            {folders.length === 0 ? <option value="">No indexed folder</option> : null}
            {folders.map((folder) => (
              <option key={folder.path} value={folder.path}>{folder.path || "Shop"}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="ai-index-label">Label</Label>
          <Select id="ai-index-label" value={classification} onChange={(e) => setClassification(e.target.value)}>
            <option value="">Use the folder label</option>
            {LABELS.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="ai-index-eccn">ECCN</Label>
          <Input id="ai-index-eccn" value={eccn} onChange={(e) => setEccn(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="ai-index-file" className="sr-only">File</Label>
        <input
          id="ai-index-file"
          type="file"
          className="text-xs"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file || !folderPath) return;
            setNote(null);
            void file.arrayBuffer().then((buf) => {
              const bytes = new Uint8Array(buf);
              index.mutate({
                data: {
                  filename: file.name,
                  folderPath,
                  classification: classification || undefined,
                  eccn: eccn || undefined,
                  base64: bytesToBase64(bytes),
                },
              });
            });
          }}
        />
        {index.isPending ? <span className="text-xs text-muted">Indexing…</span> : null}
        {index.isError ? <span className="text-xs text-danger">{(index.error as Error).message}</span> : null}
        {note ? <span className="text-xs text-muted">{note}</span> : null}
      </div>
    </form>
  );
}
