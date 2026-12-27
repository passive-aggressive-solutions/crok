import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { EstimateNumberSettings } from "@/components/estimate-number-settings";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { myAccess } from "@/lib/access";
import { cn } from "@/lib/cn";
import { foldersForIndustry, listFieldIndustries, saveFieldIndustry } from "@/lib/field-jobs";
import {
  getIndustrySeeds,
  removeIndustrySeedFile,
  saveIndustrySeedCodes,
  saveIndustrySeedFolders,
  uploadIndustrySeedFile,
} from "@/lib/industry-seeds";

type SettingsTab = "number" | "folders" | "codes";

type FolderDraft = { key: string; name: string; locked: boolean; from: string };

function folderSnap(rows: { name: string; locked: boolean }[]): string {
  return rows.map((r) => `${r.locked ? 1 : 0}\t${r.name.trim()}`).join("\n");
}

function templateFolders(data: { customFolders: boolean; folders: { name: string; locked: boolean }[] }, industry: string) {
  return (data.customFolders ? data.folders : foldersForIndustry(industry)).map((f, i) => ({
    key: `${f.name}-${i}`,
    name: f.name,
    locked: f.locked,
    from: f.name,
  }));
}

function fileSize(n: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Jobs → Settings. Job numbers, and the folders, starter files, and cost codes
 * a new job gets for the industry picked when an estimate is purchased.
 */
export function JobSetup() {
  const [tab, setTab] = useState<SettingsTab>("folders");
  const industry = useIndustryPick();
  return (
    <div
      className="flex w-full max-w-5xl flex-col md:max-h-[calc(100dvh-var(--app-header,6rem)-2.5rem)]"
      data-testid="job-setup"
      data-help="job-setup"
    >
      <div className="shrink-0">
        <h1 className="font-display text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          How this shop numbers jobs, and what a new job gets for its industry: folders, starter files, and cost codes.
          The industry is locked on the job. Changes apply to jobs opened after saving.
        </p>
        <div role="tablist" aria-label="Job settings" className="mt-4 flex flex-wrap gap-1 border-b border-border">
          {(
            [
              ["number", "Number"],
              ["folders", "Folders"],
              ["codes", "Cost codes"],
            ] as const
          ).map(([id, label]) => {
            const selected = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`job-settings-tab-${id}`}
                onClick={() => setTab(id)}
                className={cn(
                  "-mb-px h-9 border-b-2 px-3 text-sm font-medium",
                  selected ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-1">
        {tab === "number" ? <EstimateNumberSettings kind="job" /> : null}
        {tab === "folders" ? <FolderTemplate industry={industry} /> : null}
        {tab === "codes" ? <CostCodes industry={industry} /> : null}
      </div>
    </div>
  );
}

function useIndustryPick() {
  const qc = useQueryClient();
  const access = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const canEditGroups = Boolean(access.data?.canEnterCrokpit);
  const rulesQ = useQuery({ queryKey: ["field-industries"], queryFn: () => listFieldIndustries() });
  const rules = rulesQ.data ?? [];
  const [pick, setPick] = useState<number | "new" | null>(null);
  const current: number | "new" = pick ?? rules[0]?.id ?? "new";
  const selected = typeof current === "number" ? rules.find((r) => r.id === current) ?? null : null;
  const ind = selected?.name ?? "";
  const [name, setName] = useState("");
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    setName("");
    setLocked(Boolean(selected?.locked));
  }, [selected?.id, selected?.locked]);
  const dirty = current === "new" ? name.trim().length > 0 : Boolean(selected && locked !== selected.locked);
  const saveGroup = useMutation({
    mutationFn: () =>
      saveFieldIndustry({
        data: current === "new" ? { name: name.trim(), locked } : { id: current, name: selected?.name || name, locked },
      }),
    onSuccess: (row) => {
      qc.setQueryData<typeof rules>(["field-industries"], (prev) => {
        const list = prev ?? [];
        return list.some((r) => r.id === row.id) ? list.map((r) => (r.id === row.id ? row : r)) : [...list, row];
      });
      setPick(row.id);
    },
  });
  return { canEditGroups, rules, current, setPick, selected, ind, name, setName, locked, setLocked, dirty, saveGroup };
}

function IndustryBar({ industry }: { industry: ReturnType<typeof useIndustryPick> }) {
  const { canEditGroups, rules, current, setPick, name, setName, locked, setLocked, dirty, saveGroup, ind } = industry;
  return (
    <section className="rounded-xl border border-border bg-surface p-4 sm:p-5" data-help="job-setup-industry">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) saveGroup.mutate();
        }}
      >
        <div>
          <Label htmlFor="js-ind">Industry</Label>
          <Select
            id="js-ind"
            className="mt-1"
            value={String(current)}
            onChange={(e) => setPick(e.target.value === "new" ? "new" : Number(e.target.value))}
          >
            {canEditGroups ? <option value="new">New industry</option> : null}
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </div>
        {current === "new" ? (
          <div>
            <Label htmlFor="js-ind-name">Name</Label>
            <Input id="js-ind-name" className="mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="Plumbing" />
          </div>
        ) : null}
        {canEditGroups ? (
          <>
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input type="checkbox" checked={locked} onChange={(e) => setLocked(e.target.checked)} />
              Locked
            </label>
            <Button type="submit" variant={dirty ? "primary" : "secondary"} disabled={!dirty || saveGroup.isPending}>
              {current === "new" ? "Add industry" : "Save"}
            </Button>
          </>
        ) : null}
      </form>
      {saveGroup.error ? (
        <p className="mt-2 text-sm text-danger">{saveGroup.error instanceof Error ? saveGroup.error.message : "Could not save the industry."}</p>
      ) : null}
      <ul className="mt-3 flex flex-wrap gap-1.5">
        {rules.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => setPick(r.id)}
              className={cn(
                "inline-flex min-h-6 items-center rounded-full border px-2 py-1 text-[11px]",
                current === r.id ? "border-fg text-fg" : "border-border text-muted",
              )}
            >
              {r.name}
              {r.locked ? " · locked" : ""}
            </button>
          </li>
        ))}
      </ul>
      {ind ? null : <p className="mt-2 text-sm text-muted">Pick an industry to edit its template.</p>}
    </section>
  );
}

function FolderTemplate({ industry }: { industry: ReturnType<typeof useIndustryPick> }) {
  const ind = industry.ind;
  const qc = useQueryClient();
  const seedsQ = useQuery({
    queryKey: ["industry-seeds", ind],
    queryFn: () => getIndustrySeeds({ data: { industry: ind } }),
    enabled: !!ind,
  });
  const canEdit = !!seedsQ.data?.canEdit;
  const [folders, setFolders] = useState<FolderDraft[]>([]);
  const [savedSnap, setSavedSnap] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadFolder, setUploadFolder] = useState("");

  useEffect(() => {
    if (!seedsQ.data) return;
    const next = templateFolders(seedsQ.data, ind);
    setFolders(next);
    setSavedSnap(folderSnap(next));
  }, [seedsQ.data, ind]);

  const dirty = folderSnap(folders) !== savedSnap;
  const save = useMutation({
    mutationFn: () =>
      saveIndustrySeedFolders({
        data: {
          industry: ind,
          folders: folders.map((f) => ({
            name: f.name.trim(),
            locked: f.locked,
            from: f.from && f.from !== f.name.trim() ? f.from : undefined,
          })),
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["industry-seeds", ind] });
    },
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("industry", ind);
      fd.append("folder", uploadFolder);
      return uploadIndustrySeedFile({ data: fd });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["industry-seeds", ind] });
    },
  });
  const removeFile = useMutation({
    mutationFn: (file: { folder: string; filename: string }) =>
      removeIndustrySeedFile({ data: { industry: ind, folder: file.folder, filename: file.filename } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["industry-seeds", ind] });
    },
  });

  const docs = seedsQ.data?.docs ?? [];
  const err = seedsQ.error || save.error || upload.error || removeFile.error;
  const matched = new Set<string>();

  function move(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= folders.length) return;
    const copy = folders.slice();
    const [row] = copy.splice(index, 1);
    copy.splice(next, 0, row);
    setFolders(copy);
  }

  return (
    <div className="grid gap-4" data-help="job-setup-seeds">
      <IndustryBar industry={industry} />
      {!ind ? null : seedsQ.isLoading ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <section className="rounded-xl border border-border bg-surface p-4 sm:p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Folders and starter files</h2>
              <p className="mt-1 text-sm text-muted">
                A new {ind} job gets these folders. Files sit in the folder they belong to and are copied into the job&apos;s file manager.
              </p>
            </div>
          </div>
          {canEdit ? (
            <StickySaveBar
              edge="inline"
              dirty={dirty}
              pending={save.isPending}
              saveLabel="Save folders"
              error={save.isError ? (save.error instanceof Error ? save.error.message : "Save failed") : null}
              onSave={() => save.mutate()}
              onDiscard={() => {
                if (!seedsQ.data) return;
                const next = templateFolders(seedsQ.data, ind);
                setFolders(next);
                save.reset();
              }}
            />
          ) : (
            <p className="mt-3 text-sm text-muted">Only the owner or an admin can change this template.</p>
          )}
          <ul className="mt-3 grid gap-3" data-testid="job-setup-folders">
            {folders.map((folder, index) => {
              const stored = folder.from || folder.name;
              const files = docs.filter((d) => {
                const hit = d.folder.toLowerCase() === stored.toLowerCase();
                if (hit) matched.add(`${d.folder}/${d.filename}`);
                return hit;
              });
              return (
                <li key={folder.key} className="rounded-lg border border-border bg-bg p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label={`Folder ${index + 1}`}
                      value={folder.name}
                      readOnly={!canEdit}
                      onChange={(e) => setFolders(folders.map((row, i) => (i === index ? { ...row, name: e.target.value } : row)))}
                      className="min-w-40 flex-1"
                    />
                    <label className="flex items-center gap-2 text-xs text-muted">
                      <input
                        type="checkbox"
                        checked={folder.locked}
                        disabled={!canEdit}
                        onChange={(e) => setFolders(folders.map((row, i) => (i === index ? { ...row, locked: e.target.checked } : row)))}
                      />
                      Locked
                    </label>
                    {canEdit ? (
                      <div className="flex gap-1">
                        <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move ${folder.name} up`}>
                          Up
                        </Button>
                        <Button type="button" size="sm" variant="ghost" disabled={index === folders.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${folder.name} down`}>
                          Down
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setFolders(folders.filter((_, i) => i !== index))}>
                          Delete
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <ul className="mt-2 grid gap-1">
                    {files.length === 0 ? <li className="text-xs text-muted">No starter files in this folder.</li> : null}
                    {files.map((file) => (
                      <li key={`${file.folder}/${file.filename}`} className="flex flex-wrap items-center gap-2 text-sm" data-testid="job-setup-file">
                        <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                        <span className="text-xs text-muted">{fileSize(file.size ?? file.body.length)}</span>
                        {canEdit ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={removeFile.isPending}
                            onClick={() => removeFile.mutate({ folder: file.folder, filename: file.filename })}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {canEdit ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="mt-2"
                      disabled={dirty || upload.isPending || !stored.trim()}
                      onClick={() => {
                        setUploadFolder(stored);
                        fileRef.current?.click();
                      }}
                    >
                      Upload into {folder.name.trim() || "folder"}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {docs.filter((d) => !matched.has(`${d.folder}/${d.filename}`)).length ? (
            <p className="mt-3 text-xs text-muted">
              Some starter files are in a folder that is not on this list. Save the folders to drop them, or add that folder back.
            </p>
          ) : null}
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              className="mt-3"
              onClick={() =>
                setFolders([
                  ...folders,
                  { key: `new-${Date.now()}`, name: "New folder", locked: false, from: "" },
                ])
              }
            >
              Add folder
            </Button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            data-testid="job-setup-upload"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file && uploadFolder) upload.mutate(file);
            }}
          />
          {dirty && canEdit ? (
            <p className="mt-2 text-xs text-muted">Save the folder list before uploading into it.</p>
          ) : null}
          {err ? <p className="mt-2 text-sm text-danger">{err instanceof Error ? err.message : "Could not save."}</p> : null}
        </section>
      )}
    </div>
  );
}

function CostCodes({ industry }: { industry: ReturnType<typeof useIndustryPick> }) {
  const ind = industry.ind;
  const qc = useQueryClient();
  const seedsQ = useQuery({
    queryKey: ["industry-seeds", ind],
    queryFn: () => getIndustrySeeds({ data: { industry: ind } }),
    enabled: !!ind,
  });
  const [codes, setCodes] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    if (!seedsQ.data) return;
    const text = seedsQ.data.codes.map((c) => `${c.code} ${c.description}`).join("\n");
    setCodes(text);
    setSaved(text);
  }, [seedsQ.data]);
  const canEdit = !!seedsQ.data?.canEdit;
  const dirty = codes !== saved;
  const save = useMutation({
    mutationFn: () => saveIndustrySeedCodes({ data: { industry: ind, text: codes } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["industry-seeds", ind] });
    },
  });
  return (
    <div className="grid gap-4">
      <IndustryBar industry={industry} />
      {!ind ? null : (
        <section className="rounded-xl border border-border bg-surface p-4 sm:p-5">
          <h2 className="text-sm font-semibold">Cost codes</h2>
          <p className="mt-1 text-sm text-muted">One per line: the code, then the description. A new {ind || "job"} starts with this list.</p>
          {canEdit ? (
            <StickySaveBar
              edge="inline"
              dirty={dirty}
              pending={save.isPending}
              saveLabel="Save cost codes"
              error={save.isError ? (save.error instanceof Error ? save.error.message : "Save failed") : null}
              onSave={() => save.mutate()}
              onDiscard={() => {
                setCodes(saved);
                save.reset();
              }}
            />
          ) : null}
          <Label htmlFor="js-codes" className="mt-3">
            Codes
          </Label>
          <textarea
            id="js-codes"
            className="mt-1 h-64 w-full rounded-md border border-border bg-bg p-2 font-mono text-xs text-fg focus:border-border-strong focus:outline-none"
            value={codes}
            readOnly={!canEdit}
            onChange={(e) => setCodes(e.target.value)}
          />
          {save.data ? <p className="mt-2 text-sm text-ok">Saved {save.data.count} cost codes.</p> : null}
          {seedsQ.error ? (
            <p className="mt-2 text-sm text-danger">{seedsQ.error instanceof Error ? seedsQ.error.message : "Could not load cost codes."}</p>
          ) : null}
        </section>
      )}
    </div>
  );
}
