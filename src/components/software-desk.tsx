import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { useDirtyForm } from "@/components/save/use-dirty-form";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { UPLOAD_CHUNK_BYTES, fileToBase64 } from "@/lib/file-b64";
import { LEAVE_PROMPT, unsavedActive } from "@/lib/save-standard";
import {
  SOFTWARE_CATEGORIES,
  SOFTWARE_LICENSES,
  SOFTWARE_MAX_BYTES,
  SOFTWARE_PLATFORMS,
  SOFTWARE_TOO_BIG,
  categoryLabel,
  formatSoftwareBytes,
  licenseLabel,
  platformLabel,
  softwareOnTab,
  type SoftwareDesk,
  type SoftwareDraft,
  type SoftwareItemView,
} from "@/lib/software-core";
import {
  archiveSoftwareItem,
  deleteSoftwareFile,
  deleteSoftwareItem,
  fetchSoftwareFile,
  getSoftwareDesk,
  putSoftwareChunk,
  saveSoftwareItemFn,
  startSoftwareUpload,
} from "@/lib/software";
import { PHONE_TAPS } from "@/lib/tap";

type Tab = "windows" | "linux" | "manage";

const BLANK: SoftwareDraft = {
  id: null,
  name: "",
  vendor: "",
  platform: "windows",
  version: "",
  category: "utilities",
  licenseKind: "open_source",
  licenseName: "",
  homepageUrl: "",
  description: "",
  notes: "",
  roles: [],
};

/** Same warning Company Modules shows when a file module has no volume. */
function NoVolumeBadge({ dataset }: { dataset?: string }) {
  const title = dataset
    ? `Assign ${dataset} before this module can save a file.`
    : "No disk space mapped yet.";
  return (
    <span data-testid="no-volume" title={title} className="inline-flex shrink-0 rounded-full border border-warn/50 px-1.5 text-[10px] font-medium uppercase tracking-wider text-warn">
      No volume{dataset ? ` · ${dataset}` : ""}
    </span>
  );
}

function errText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return "That did not work.";
}

function draftFrom(item: SoftwareItemView): SoftwareDraft {
  return {
    id: item.id,
    name: item.name,
    vendor: item.vendor,
    platform: item.platform,
    version: item.version,
    category: item.category,
    licenseKind: item.licenseKind,
    licenseName: item.licenseName,
    homepageUrl: item.homepageUrl,
    description: item.description,
    notes: item.notes,
    roles: [...item.roles],
  };
}

function DeviceTime({ iso }: { iso: string }) {
  const [text, setText] = useState("");
  useEffect(() => {
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) setText(formatDeviceDateTime(parsed));
  }, [iso]);
  return <time dateTime={iso}>{text}</time>;
}

export function SoftwareDesk() {
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["software-desk"], queryFn: () => getSoftwareDesk() });
  const [tab, setTab] = useState<Tab>("windows");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<SoftwareDraft>(BLANK);
  const [baseline, setBaseline] = useState<SoftwareDraft>(BLANK);
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null);
  const [actionError, setActionError] = useState("");
  const [copied, setCopied] = useState("");
  const [fetchUrl, setFetchUrl] = useState("");
  const { dirty } = useDirtyForm({ value: draft, baseline, warn: tab === "manage" && editing != null });

  function pickTab(next: Tab) {
    if (next === tab) return;
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    setTab(next);
    setActionError("");
  }

  function beginNew() {
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    setEditing("new");
    setDraft(BLANK);
    setBaseline(BLANK);
    setFetchUrl("");
    setActionError("");
  }

  function beginEdit(item: SoftwareItemView) {
    if (unsavedActive() && !window.confirm(LEAVE_PROMPT)) return;
    const next = draftFrom(item);
    setEditing(item.id);
    setDraft(next);
    setBaseline(next);
    setFetchUrl("");
    setActionError("");
  }

  const save = useMutation({
    mutationFn: () =>
      saveSoftwareItemFn({
        data: {
          ...draft,
          licenseName: draft.licenseKind === "open_source" ? draft.licenseName : "",
          roles: draft.licenseKind === "licensed" ? draft.roles : [],
        },
      }),
    onSuccess: async (saved) => {
      setBaseline({ ...draft, id: saved.id });
      setDraft((prev) => ({ ...prev, id: saved.id }));
      setEditing(saved.id);
      setActionError("");
      await qc.invalidateQueries({ queryKey: ["software-desk"] });
    },
    onError: (err) => setActionError(errText(err)),
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ["software-desk"] });

  async function uploadFiles(list: FileList, itemId: number) {
    setActionError("");
    for (const file of [...list]) {
      if (file.size > SOFTWARE_MAX_BYTES) throw new Error(SOFTWARE_TOO_BIG);
      if (!file.size) throw new Error("That file is empty.");
      setProgress({ name: file.name, pct: 0 });
      const started = await startSoftwareUpload({
        data: { itemId, filename: file.name, totalBytes: file.size },
      });
      let offset = 0;
      while (offset < file.size) {
        const end = Math.min(file.size, offset + UPLOAD_CHUNK_BYTES);
        const base64 = await fileToBase64(file.slice(offset, end));
        await putSoftwareChunk({ data: { uploadId: started.uploadId, offset, base64 } });
        offset = end;
        setProgress({ name: file.name, pct: Math.round((offset / file.size) * 100) });
      }
    }
    setProgress(null);
    await refresh();
  }

  const data = desk.data;
  const live = editing != null && editing !== "new" ? data?.items.find((item) => item.id === editing) : undefined;

  return (
    <div data-testid="software-desk" className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", PHONE_TAPS)}>
      <div className="shrink-0">
        <h1 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">Software</h1>
        <p className="text-xs text-muted">License keys and activation codes are not stored here.</p>
      </div>
      <div role="tablist" aria-label="Software" data-help="software-tabs" className="mt-2 flex shrink-0 gap-1 overflow-x-auto border-b border-border pb-px">
        {(
          [
            ["windows", "Windows"],
            ["linux", "Linux"],
            ...(data?.canManage ? ([["manage", "Manage"]] as const) : []),
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            data-testid={`software-tab-${id}`}
            className={cn(
              "px-3 py-2 text-sm",
              tab === id ? "border-b-2 border-primary font-medium text-fg" : "text-muted",
            )}
            onClick={() => pickTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {data && !data.volume.ready ? (
        <p className="mt-2 shrink-0 text-xs text-warn">
          <NoVolumeBadge dataset={data.volume.dataset} />
        </p>
      ) : null}
      {desk.isLoading ? <p className="mt-3 text-sm text-muted">Loading the library…</p> : null}
      {desk.error ? <p className="mt-3 text-sm text-danger">{errText(desk.error)}</p> : null}
      {data && tab !== "manage" ? (
        <Browse
          data={data}
          tab={tab}
          q={q}
          category={category}
          archived={archived}
          copied={copied}
          onQ={setQ}
          onCategory={setCategory}
          onArchived={setArchived}
          onCopy={async (sha) => {
            try {
              await navigator.clipboard.writeText(sha);
              setCopied(sha);
            } catch {
              setCopied("");
            }
          }}
        />
      ) : null}
      {data && tab === "manage" && data.canManage ? (
        <div className="mt-2 flex min-h-0 flex-1 flex-col" data-help="software-manage">
          <StickySaveBar
            edge="inline"
            dirty={dirty}
            pending={save.isPending}
            valid={draft.name.trim().length > 0}
            error={actionError || null}
            saveLabel={draft.id == null ? "Add" : "Save"}
            onSave={() => save.mutate()}
            onDiscard={() => {
              setDraft(baseline);
              setActionError("");
            }}
          />
          <div className="min-h-0 flex-1 overflow-y-auto pt-3">
            <div className="mb-3 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={beginNew}>
                Add software
              </Button>
              {data.items.map((item) => (
                <Button key={item.id} type="button" size="sm" variant={editing === item.id ? "primary" : "ghost"} onClick={() => beginEdit(item)}>
                  {item.name}
                </Button>
              ))}
            </div>
            {editing == null ? (
              <p className="text-sm text-muted">Pick an entry or add one. Files are uploaded after the entry is saved.</p>
            ) : (
              <ItemForm
                draft={draft}
                roles={data.roles}
                onChange={setDraft}
              />
            )}
            {live ? (
              <FilePanel
                item={live}
                progress={progress}
                fetchUrl={fetchUrl}
                onFetchUrl={setFetchUrl}
                onUpload={async (list) => {
                  try {
                    await uploadFiles(list, live.id);
                  } catch (err) {
                    setProgress(null);
                    setActionError(errText(err));
                  }
                }}
                onFetch={async () => {
                  setActionError("");
                  try {
                    await fetchSoftwareFile({ data: { itemId: live.id, url: fetchUrl } });
                    setFetchUrl("");
                    await refresh();
                  } catch (err) {
                    setActionError(errText(err));
                  }
                }}
                onDeleteFile={async (id) => {
                  if (!window.confirm("Delete this file?")) return;
                  try {
                    await deleteSoftwareFile({ data: { id } });
                    await refresh();
                  } catch (err) {
                    setActionError(errText(err));
                  }
                }}
                onArchive={async () => {
                  try {
                    await archiveSoftwareItem({
                      data: { id: live.id, status: live.status === "current" ? "archived" : "current" },
                    });
                    await refresh();
                  } catch (err) {
                    setActionError(errText(err));
                  }
                }}
                onDeleteItem={async () => {
                  if (!window.confirm("Delete this software entry and its files?")) return;
                  try {
                    await deleteSoftwareItem({ data: { id: live.id } });
                    setEditing(null);
                    setDraft(BLANK);
                    setBaseline(BLANK);
                    await refresh();
                  } catch (err) {
                    setActionError(errText(err));
                  }
                }}
              />
            ) : null}
            {data.canSeeLog ? <DownloadLog rows={data.log} /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Browse({
  data,
  tab,
  q,
  category,
  archived,
  copied,
  onQ,
  onCategory,
  onArchived,
  onCopy,
}: {
  data: SoftwareDesk;
  tab: "windows" | "linux";
  q: string;
  category: string;
  archived: boolean;
  copied: string;
  onQ: (value: string) => void;
  onCategory: (value: string) => void;
  onArchived: (value: boolean) => void;
  onCopy: (sha: string) => void;
}) {
  const items = data.items.filter((item) => softwareOnTab(item, tab, { q, category, archived }));
  return (
    <>
      <div className="mt-2 flex shrink-0 flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          <Label htmlFor="software-search">Search</Label>
          <Input id="software-search" data-help="software-search" value={q} onChange={(e) => onQ(e.target.value)} placeholder="Name or vendor" />
        </div>
        <div>
          <Label htmlFor="software-category">Category</Label>
          <Select id="software-category" value={category} onChange={(e) => onCategory(e.target.value)}>
            <option value="">All</option>
            {SOFTWARE_CATEGORIES.map((row) => (
              <option key={row.id} value={row.id}>{row.label}</option>
            ))}
          </Select>
        </div>
        <label className="mb-2 flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={archived} onChange={(e) => onArchived(e.target.checked)} />
          Show archived
        </label>
      </div>
      <div data-help="software-list" className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto pb-4">
        {items.length === 0 ? <p className="text-sm text-muted">Nothing matches.</p> : null}
        {items.map((item) => (
          <article key={item.id} className="rounded-lg border border-border bg-surface px-3 py-3" data-testid={`software-item-${item.slug || item.id}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-display text-lg font-semibold">{item.name}</h2>
              <p className="text-xs text-muted">
                {platformLabel(item.platform)} · {categoryLabel(item.category)}
                {item.status === "archived" ? " · Archived" : ""}
              </p>
            </div>
            <p className="text-sm text-muted">{item.vendor}{item.version ? ` · ${item.version}` : ""} · {licenseLabel(item.licenseKind, item.licenseName)}</p>
            {item.description ? <p className="mt-1 text-sm">{item.description}</p> : null}
            {item.homepageUrl ? (
              <a className="mt-1 inline-block text-sm text-primary underline" href={item.homepageUrl} target="_blank" rel="noreferrer">
                Official site
              </a>
            ) : null}
            {item.files.length === 0 ? <p className="mt-2 text-sm text-muted" data-testid="software-no-file">No file yet</p> : null}
            <ul className="mt-2 space-y-2">
              {item.files.map((file) => (
                <li key={file.id} className="rounded-md border border-border px-2 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{file.filename}</span>
                    <span className="text-muted">{formatSoftwareBytes(file.sizeBytes)}</span>
                    <a className="text-primary underline" href={`/api/software-file?id=${file.id}`}>Download</a>
                  </div>
                  <p className="mt-1 break-all font-mono text-xs text-muted">
                    sha256 {file.sha256}{" "}
                    <button type="button" className="text-primary underline" onClick={() => onCopy(file.sha256)}>
                      {copied === file.sha256 ? "Copied" : "Copy sha256"}
                    </button>
                  </p>
                  <p className="text-xs text-muted">
                    Uploaded by {file.uploadedBy} · <DeviceTime iso={file.uploadedAt} />
                    {file.checksumNote ? ` · ${file.checksumNote}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </>
  );
}

function ItemForm({
  draft,
  roles,
  onChange,
}: {
  draft: SoftwareDraft;
  roles: SoftwareDesk["roles"];
  onChange: (next: SoftwareDraft) => void;
}) {
  const set = (patch: Partial<SoftwareDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <Label htmlFor="software-name">Name</Label>
        <Input id="software-name" data-help="software-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
      </div>
      <div>
        <Label htmlFor="software-vendor">Vendor</Label>
        <Input id="software-vendor" value={draft.vendor} onChange={(e) => set({ vendor: e.target.value })} />
      </div>
      <div>
        <Label htmlFor="software-platform">Platform</Label>
        <Select id="software-platform" value={draft.platform} onChange={(e) => set({ platform: e.target.value })}>
          {SOFTWARE_PLATFORMS.map((row) => (
            <option key={row.id} value={row.id}>{row.label}</option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="software-version">Version</Label>
        <Input id="software-version" value={draft.version} onChange={(e) => set({ version: e.target.value })} />
      </div>
      <div>
        <Label htmlFor="software-kind">Category</Label>
        <Select id="software-kind" value={draft.category} onChange={(e) => set({ category: e.target.value })}>
          {SOFTWARE_CATEGORIES.map((row) => (
            <option key={row.id} value={row.id}>{row.label}</option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="software-license">License</Label>
        <Select id="software-license" value={draft.licenseKind} onChange={(e) => set({ licenseKind: e.target.value })}>
          {SOFTWARE_LICENSES.map((row) => (
            <option key={row.id} value={row.id}>{row.label}</option>
          ))}
        </Select>
      </div>
      {draft.licenseKind === "open_source" ? (
        <div className="sm:col-span-2">
          <Label htmlFor="software-license-name">License name</Label>
          <Input id="software-license-name" value={draft.licenseName} onChange={(e) => set({ licenseName: e.target.value })} placeholder="GPL-3.0-or-later" />
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <Label htmlFor="software-home">Official homepage</Label>
        <Input id="software-home" value={draft.homepageUrl} onChange={(e) => set({ homepageUrl: e.target.value })} placeholder="https://" />
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor="software-description">Description</Label>
        <Input id="software-description" value={draft.description} onChange={(e) => set({ description: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor="software-notes">Notes</Label>
        <Textarea id="software-notes" value={draft.notes} onChange={(e) => set({ notes: e.target.value })} />
      </div>
      {draft.licenseKind === "licensed" ? (
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Limit to roles</legend>
          <p className="mb-2 text-xs text-muted">Leave this empty and every signed-in person can download it.</p>
          {roles.length === 0 ? <p className="text-sm text-muted">No shop roles yet.</p> : null}
          <div className="flex flex-wrap gap-3">
            {roles.map((role) => (
              <label key={role.slug} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.roles.includes(role.slug)}
                  onChange={(e) => {
                    const rolesNext = e.target.checked
                      ? [...draft.roles, role.slug]
                      : draft.roles.filter((slug) => slug !== role.slug);
                    set({ roles: rolesNext });
                  }}
                />
                {role.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
    </div>
  );
}

function FilePanel({
  item,
  progress,
  fetchUrl,
  onFetchUrl,
  onUpload,
  onFetch,
  onDeleteFile,
  onArchive,
  onDeleteItem,
}: {
  item: SoftwareItemView;
  progress: { name: string; pct: number } | null;
  fetchUrl: string;
  onFetchUrl: (value: string) => void;
  onUpload: (list: FileList) => Promise<void>;
  onFetch: () => Promise<void>;
  onDeleteFile: (id: number) => Promise<void>;
  onArchive: () => Promise<void>;
  onDeleteItem: () => Promise<void>;
}) {
  return (
    <div className="mt-4 border-t border-border pt-3">
      <h3 className="text-sm font-medium">Files</h3>
      {item.files.length === 0 ? <p className="mt-1 text-sm text-muted" data-testid="software-no-file">No file yet</p> : null}
      <ul className="mt-2 space-y-1 text-sm">
        {item.files.map((file) => (
          <li key={file.id} className="flex flex-wrap items-center gap-2">
            <span>{file.filename}</span>
            <span className="text-muted">{formatSoftwareBytes(file.sizeBytes)}</span>
            <button type="button" className="text-danger underline" onClick={() => void onDeleteFile(file.id)}>Delete file</button>
          </li>
        ))}
      </ul>
      <div className="mt-3">
        <Label htmlFor="software-upload">Upload package files</Label>
        <input
          id="software-upload"
          data-testid="software-upload"
          type="file"
          multiple
          onChange={(e) => {
            const list = e.target.files;
            e.target.value = "";
            if (list && list.length) void onUpload(list);
          }}
        />
        <p className="mt-1 text-xs text-muted">Each file is scanned on its own. A file over 2 GB is refused.</p>
        {progress ? (
          <p className="mt-1 text-xs" role="status">
            Uploading {progress.name}… {progress.pct}%
            <progress className="ml-2 align-middle" value={progress.pct} max={100} />
          </p>
        ) : null}
      </div>
      {item.canFetch ? (
        <div className="mt-3">
          <Label htmlFor="software-fetch-url">Official release URL</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="software-fetch-url" value={fetchUrl} onChange={(e) => onFetchUrl(e.target.value)} placeholder="https://" />
            <Button type="button" size="sm" variant="secondary" disabled={!fetchUrl.trim()} onClick={() => void onFetch()}>
              Fetch
            </Button>
          </div>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => void onArchive()}>
          {item.status === "current" ? "Archive" : "Restore"}
        </Button>
        <Button type="button" size="sm" variant="danger" onClick={() => void onDeleteItem()}>
          Delete entry
        </Button>
      </div>
    </div>
  );
}

function DownloadLog({ rows }: { rows: SoftwareDesk["log"] }) {
  return (
    <div className="mt-6 border-t border-border pt-3" data-testid="software-download-log">
      <h3 className="text-sm font-medium">Download log</h3>
      {rows.length === 0 ? <p className="mt-1 text-sm text-muted">No downloads yet.</p> : null}
      <ul className="mt-2 space-y-1 text-sm">
        {rows.map((row) => (
          <li key={row.id}>
            {row.userId} · {row.itemName} · {row.filename} · <DeviceTime iso={row.downloadedAt} />
          </li>
        ))}
      </ul>
    </div>
  );
}
