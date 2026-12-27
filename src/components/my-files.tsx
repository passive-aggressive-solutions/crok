import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Presentation,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { PaneModal } from "@/components/ui/pane-frame";
import { cn } from "@/lib/cn";
import {
  cancelUpload,
  completeUpload,
  CUBBY_MAX_FILE,
  CubbyError,
  displayName,
  formatBytes,
  listUploads,
  officeKindOf,
  previewKind,
  putChunk,
  resumeKey,
  sha256Hex,
  uploadStatus,
  type CubbyFile,
  type CubbyUpload,
  type PreviewKind,
} from "@/lib/cubby";
import { myFilesModule } from "@/lib/my-files-adapter";
import { useOfficeWarm } from "@/components/office-warm";
import { officePath } from "@/lib/office";
import { prefetchOfficeSession } from "@/lib/office-docs";
import { markOfficeOpenClick } from "@/lib/office-open-timing";
import { requestOfficeOpen } from "@/lib/office-open";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { PHONE_TAPS } from "@/lib/tap";
import { freeName, isMyFilesLocked } from "@/lib/folder-trash-core";
import { browserBytes, browserType, filesOutsideFolders, folderPasteTargetOk, topFolders } from "@/lib/file-browser-core";
import { FileBrowser, setBrowserClip, useBrowserClip, type BrowserClip, type BrowserItem, type BrowserNode } from "@/components/file-browser";

const {
  list: cubbyIndex,
  search: cubbySearch,
  read: fileLink,
  write: startUpload,
  renameFile,
  renameFolder,
  newFolder: createFolder,
  move: moveFile,
  copy: copyFile,
  trashFile: deleteFile,
  trashFolder: deleteFolder,
  restore: restoreFile,
  remove: purgeMyFile,
  trash: cubbyTrash,
} = myFilesModule;

const CHUNK = 8 * 1024 * 1024;
const LAYOUT_KEY = "crok-cubby-layout:v1";
const GROUP = "my-files";
const DRAG = "application/x-crok-my-files";

type FilesClip = { files: { id: string; folder: string }[]; folders: string[] };
type UploadItem = {
  key: string;
  file: File;
  folder: string;
  uploadId?: string;
  sent: number;
  status: "queued" | "uploading" | "paused" | "done" | "error";
  error?: string;
};
type Preview = { file: CubbyFile; url: string; kind: PreviewKind };

const btn = "inline-flex h-8 items-center gap-1 rounded-sm border border-border px-2 text-xs disabled:opacity-50";
const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
const joinFolder = (a: string, b: string) => (a ? `${a}/${b}` : b);
const parentOf = (f: string) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "");
const leafOf = (f: string) => f.slice(f.lastIndexOf("/") + 1);

function errText(err: unknown, fallback: string) {
  if (err instanceof CubbyError) {
    if (err.status === 404) return "That file is not in your My Files.";
    return err.message;
  }
  if (err instanceof Error && /ticket|sign/i.test(err.message)) return "Could not confirm your sign-in for My Files.";
  return fallback;
}

export function TypeIcon({ file, className }: { file: { ext: string }; className?: string }) {
  const e = file.ext.toLowerCase();
  const cls = cn("shrink-0 text-muted", className);
  if (["docx", "doc", "odt", "rtf", "txt", "md", "pdf"].includes(e)) return <FileText className={cls} aria-hidden />;
  if (["xlsx", "xls", "ods", "csv"].includes(e)) return <FileSpreadsheet className={cls} aria-hidden />;
  if (["pptx", "ppt", "odp"].includes(e)) return <Presentation className={cls} aria-hidden />;
  if (previewKind(file) === "image" || ["svg", "heic", "tif", "tiff"].includes(e)) return <FileImage className={cls} aria-hidden />;
  if (previewKind(file) === "video") return <FileVideo className={cls} aria-hidden />;
  if (previewKind(file) === "audio") return <FileAudio className={cls} aria-hidden />;
  if (["zip", "7z", "rar", "gz", "tar"].includes(e)) return <FileArchive className={cls} aria-hidden />;
  return <FileIcon className={cls} aria-hidden />;
}

function buildTree(paths: string[]): BrowserNode[] {
  const nodes = new Map<string, BrowserNode>();
  const ensure = (path: string): BrowserNode => {
    const hit = nodes.get(path);
    if (hit) return hit;
    const parent = parentOf(path);
    const node: BrowserNode = {
      id: path,
      name: leafOf(path),
      locked: isMyFilesLocked(path),
      parentId: parent || null,
      children: [],
    };
    nodes.set(path, node);
    if (parent) ensure(parent).children.push(node);
    return node;
  };
  for (const p of [...paths].sort((a, b) => a.localeCompare(b))) ensure(p);
  for (const n of nodes.values()) n.children.sort((a, b) => a.name.localeCompare(b.name));
  return [...nodes.values()].filter((n) => !n.parentId);
}

function fileItem(file: CubbyFile, by: string, clip: BrowserClip<FilesClip> | null, showPath: boolean): BrowserItem {
  const name = displayName(file);
  return {
    key: `f${file.id}`,
    kind: "file",
    id: file.id,
    name: showPath && file.folder ? `${file.folder}/${name}` : name,
    locked: false,
    type: browserType(name, file.mime),
    size: file.size,
    sizeLabel: browserBytes(file.size),
    at: file.updatedAt || file.createdAt || "",
    by,
    status: "Private",
    statusWarn: false,
    versions: 1,
    childFolders: 0,
    fileCount: 0,
    cut: !!clip && clip.mode === "cut" && clip.data.files.some((f) => f.id === file.id),
  };
}

function folderItem(path: string, files: CubbyFile[], folders: string[], clip: BrowserClip<FilesClip> | null, showPath: boolean): BrowserItem {
  const inside = files.filter((f) => f.folder === path || f.folder.startsWith(`${path}/`));
  const subs = folders.filter((f) => f.startsWith(`${path}/`));
  const at = inside.reduce((m, f) => ((f.updatedAt || "") > m ? f.updatedAt || "" : m), "");
  const lockedChild = folders.find((f) => parentOf(f) === path && isMyFilesLocked(f));
  return {
    key: `d${path}`,
    kind: "folder",
    id: path,
    name: showPath ? path : leafOf(path),
    locked: isMyFilesLocked(path),
    holdsLockedName: lockedChild ? leafOf(lockedChild) : undefined,
    type: "",
    size: -1,
    sizeLabel: inside.length ? `${inside.length} file${inside.length === 1 ? "" : "s"}` : "",
    at,
    by: "",
    status: "",
    statusWarn: false,
    versions: 0,
    childFolders: subs.length,
    fileCount: inside.length,
    cut: !!clip && clip.mode === "cut" && clip.data.folders.includes(path),
  };
}

/** S-420 My Files: the signed-in user's private cubby. */
export function MyFiles() {
  useOfficeWarm();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { user } = useCurrentUserState();
  const userId = user?.id ?? "";
  const by = user?.displayName || "You";
  const [folder, setFolder] = useState("");
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; nonce: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [renameRequest, setRenameRequest] = useState<{ key: string; nonce: number } | null>(null);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const stopRef = useRef(new Set<string>());
  const runningRef = useRef(false);
  const clipNow = useBrowserClip<FilesClip>(GROUP);

  useEffect(() => {
    try {
      const v = window.localStorage.getItem(LAYOUT_KEY);
      if (v === "grid" || v === "list") setLayout(v);
    } catch {
      // storage unavailable (private mode): fine
    }
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => setQ(query.trim()), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  const indexQ = useQuery({ queryKey: ["cubby-index"], queryFn: cubbyIndex, staleTime: 5_000 });
  const searchQ = useQuery({
    queryKey: ["cubby-search", q],
    queryFn: () => cubbySearch(q),
    enabled: q.length > 0,
  });
  const unfinishedQ = useQuery({ queryKey: ["cubby-uploads"], queryFn: listUploads, staleTime: 30_000 });

  const files = useMemo(() => indexQ.data?.files ?? [], [indexQ.data]);
  const folders = useMemo(() => indexQ.data?.folders ?? [], [indexQ.data]);
  const usage = indexQ.data?.usage;
  const maxFile = usage?.maxFile ?? CUBBY_MAX_FILE;
  const searching = q.length > 0;

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["cubby-index"] });
    void qc.invalidateQueries({ queryKey: ["cubby-trash"] });
    void qc.invalidateQueries({ queryKey: ["cubby-search"] });
    void qc.invalidateQueries({ queryKey: ["cubby-uploads"] });
  }, [qc]);

  useEffect(() => {
    if (folder && indexQ.data && !folders.includes(folder)) setFolder("");
  }, [folder, folders, indexQ.data]);

  const say = (text: string, bad?: boolean) => setNotice({ text, bad, nonce: Date.now() });

  const nodes = useMemo(() => buildTree(folders), [folders]);
  const items = useMemo(() => {
    if (searching) {
      const foundFolders = searchQ.data?.folders ?? [];
      const foundFiles = searchQ.data?.files ?? [];
      return [
        ...foundFolders.map((p) => folderItem(p, files, folders, clipNow, true)),
        ...foundFiles.map((f) => fileItem(f, by, clipNow, true)),
      ];
    }
    return [
      ...folders.filter((f) => parentOf(f) === folder).map((p) => folderItem(p, files, folders, clipNow, false)),
      ...files.filter((f) => f.folder === folder).map((f) => fileItem(f, by, clipNow, false)),
    ];
  }, [searching, searchQ.data, files, folders, folder, clipNow, by]);

  function patch(key: string, change: Partial<UploadItem>) {
    setUploads((cur) => cur.map((u) => (u.key === key ? { ...u, ...change } : u)));
  }

  function addFiles(list: FileList | File[], target = folder) {
    const unfinished = unfinishedQ.data ?? [];
    const next: UploadItem[] = [];
    for (const file of Array.from(list)) {
      const match = unfinished.find((u) => displayName(u) === file.name && u.size === file.size && u.folder === target);
      next.push({
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        folder: target,
        uploadId: match?.id,
        sent: match?.received ?? 0,
        status: "queued",
      });
    }
    if (next.length) setUploads((cur) => [...cur.filter((u) => u.status !== "done"), ...next]);
  }

  const runOne = useCallback(
    async (item: UploadItem) => {
      const { file } = item;
      patch(item.key, { status: "uploading", error: undefined });
      if (file.size > maxFile) {
        patch(item.key, { status: "error", error: `Over the ${formatBytes(maxFile)} limit.` });
        return;
      }
      const rk = resumeKey(userId, file, item.folder);
      try {
        let up: CubbyUpload | null = null;
        let known = item.uploadId;
        try {
          known = known || window.localStorage.getItem(rk) || undefined;
        } catch {
          // storage unavailable (private mode): fine
        }
        if (known) up = await uploadStatus(known);
        if (up && up.size !== file.size) up = null;
        if (!up) {
          up = await startUpload(file.name, item.folder, file.size);
          try {
            window.localStorage.setItem(rk, up.id);
          } catch {
            // storage unavailable (private mode): fine
          }
        }
        patch(item.key, { uploadId: up.id, sent: up.received });
        let offset = up.received;
        let failures = 0;
        while (offset < file.size) {
          if (stopRef.current.has(item.key)) {
            stopRef.current.delete(item.key);
            patch(item.key, { status: "paused", sent: offset });
            return;
          }
          const end = Math.min(offset + CHUNK, file.size);
          try {
            const buf = await file.slice(offset, end).arrayBuffer();
            const sum = await sha256Hex(buf);
            const r = await putChunk(up.id, offset, new Blob([buf]), sum);
            offset = r.received;
            failures = 0;
            patch(item.key, { sent: offset });
          } catch (err) {
            if (err instanceof CubbyError && err.status === 409 && typeof err.body.received === "number") {
              offset = err.body.received;
              continue;
            }
            if (err instanceof CubbyError && err.status < 500 && ![408, 422, 429].includes(err.status)) throw err;
            failures++;
            if (failures > 5) {
              patch(item.key, { status: "paused", sent: offset, error: "Connection trouble. Resume when you are back online." });
              return;
            }
            await sleep(Math.min(16_000, 1000 * 2 ** failures));
            const st = await uploadStatus(up.id).catch(() => undefined);
            if (st === null) throw new Error("The server dropped this upload. Add the file again.");
            if (st) offset = st.received;
          }
        }
        await completeUpload(up.id);
        try {
          window.localStorage.removeItem(rk);
        } catch {
          // storage unavailable (private mode): fine
        }
        patch(item.key, { status: "done", sent: file.size });
        refresh();
      } catch (err) {
        if (err instanceof CubbyError && err.status === 404) {
          try {
            window.localStorage.removeItem(rk);
          } catch {
            // storage unavailable (private mode): fine
          }
        }
        patch(item.key, { status: "error", error: errText(err, err instanceof Error ? err.message : "Upload failed.") });
        refresh();
      }
    },
    [maxFile, refresh, userId],
  );

  useEffect(() => {
    if (runningRef.current) return;
    const next = uploads.find((u) => u.status === "queued");
    if (!next) return;
    runningRef.current = true;
    void runOne(next).finally(() => {
      runningRef.current = false;
      setUploads((cur) => [...cur]);
    });
  }, [uploads, runOne]);

  async function run(fn: () => Promise<void>, fail: string) {
    setBusy(true);
    try {
      await fn();
      refresh();
    } catch (err) {
      say(errText(err, fail), true);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function openItem(item: BrowserItem) {
    if (item.kind === "folder") {
      setFolder(item.id);
      setQuery("");
      return;
    }
    const file = files.find((f) => f.id === item.id) ?? searchQ.data?.files.find((f) => f.id === item.id);
    if (!file) return;
    const kind = officeKindOf(file);
    if (kind && kind !== "pdf") {
      markOfficeOpenClick(file.id);
      requestOfficeOpen(kind, file.id, file.name);
      void navigate({ to: officePath(kind) });
      return;
    }
    const pk = previewKind(file);
    if (!pk) {
      downloadItems([item]);
      return;
    }
    try {
      const link = await fileLink(file.id, "inline");
      setPreview({ file, url: link.url, kind: pk });
    } catch (err) {
      say(errText(err, `Could not open "${displayName(file)}".`), true);
    }
  }

  function downloadItems(list: BrowserItem[]) {
    const picked = list.filter((i) => i.kind === "file");
    if (!picked.length) return;
    void run(async () => {
      for (const item of picked) {
        const link = await fileLink(item.id, "download");
        const a = document.createElement("a");
        a.href = link.url;
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      say(picked.length === 1 ? `Downloaded ${picked[0].name}.` : `${picked.length} downloaded.`);
    }, "Could not download that.");
  }

  function toClip(mode: "cut" | "copy", list: BrowserItem[]) {
    if (!list.length) return;
    if (mode === "cut" && list.some((i) => i.kind === "folder" && i.locked)) {
      say("Fixed folders can be copied, not cut.", true);
      return;
    }
    const data: FilesClip = {
      files: list.filter((i) => i.kind === "file").map((i) => ({ id: i.id, folder: files.find((f) => f.id === i.id)?.folder ?? "" })),
      folders: list.filter((i) => i.kind === "folder").map((i) => i.id),
    };
    const label = list.length === 1 ? list[0].name : `${list.length} items`;
    setBrowserClip(GROUP, { mode, label, data });
    say(`${mode === "cut" ? "Cut" : "Copied"} ${label}. Open a folder and paste.`);
  }

  async function copyTree(from: string, destParent: string, taken: Set<string>) {
    const leaf = freeName(leafOf(from), taken, "copy");
    taken.add(leaf);
    const dest = joinFolder(destParent, leaf);
    await createFolder(dest);
    for (const file of files.filter((f) => f.folder === from)) await copyFile(file.id, dest);
    const childTaken = new Set<string>();
    for (const child of folders.filter((f) => parentOf(f) === from)) await copyTree(child, dest, childTaken);
  }

  function pasteClip(target: string, src: BrowserClip<FilesClip>) {
    if (!folderPasteTargetOk(src.data.folders, target)) {
      say("A folder cannot move inside itself.", true);
      return;
    }
    const depth = target ? target.split("/").length : 0;
    if (src.data.folders.length && depth >= 8) {
      say("That folder is as deep as My Files allows.", true);
      return;
    }
    void run(async () => {
      const moving = new Set(src.mode === "cut" ? src.data.folders : []);
      const taken = new Set(folders.filter((f) => parentOf(f) === target && !moving.has(f)).map(leafOf));
      for (const file of src.data.files) {
        if (src.mode === "cut") {
          if (file.folder !== target) await moveFile(file.id, target);
        } else await copyFile(file.id, target);
      }
      for (const path of topFolders(src.data.folders)) {
        if (src.mode === "cut") {
          const leaf = freeName(leafOf(path), taken, "move");
          const dest = joinFolder(target, leaf);
          if (dest !== path) {
            taken.add(leaf);
            await renameFolder(path, dest);
          }
        } else await copyTree(path, target, taken);
      }
      if (src.mode === "cut") setBrowserClip(GROUP, null);
      say(`${src.mode === "cut" ? "Moved" : "Pasted"} ${src.label}.`);
    }, "Could not paste.");
  }

  function remove(list: BrowserItem[]) {
    const folderPaths = topFolders(list.filter((i) => i.kind === "folder").map((i) => i.id));
    const loose = filesOutsideFolders(
      list.filter((i) => i.kind === "file").map((i) => ({ id: i.id, folder: files.find((f) => f.id === i.id)?.folder ?? "" })),
      folderPaths,
    );
    void run(async () => {
      for (const file of loose) await deleteFile(file.id);
      for (const path of folderPaths) await deleteFolder(path);
      if (folder && folderPaths.some((p) => folder === p || folder.startsWith(`${p}/`))) setFolder(parentOf(folderPaths[0] || folder));
      say(`Deleted ${list.length === 1 ? list[0].name : `${list.length} items`}.`);
    }, "Could not delete that.");
  }

  function renameItem(item: BrowserItem, name: string) {
    const next = name.trim();
    if (!next || next === item.name) return;
    if (item.kind === "folder") {
      void run(async () => {
        const r = await renameFolder(item.id, joinFolder(parentOf(item.id), next));
        if (folder === item.id || folder.startsWith(`${item.id}/`)) setFolder(r.folder + folder.slice(item.id.length));
        say(`Renamed to ${next}.`);
      }, "Could not rename that folder.");
      return;
    }
    const file = files.find((f) => f.id === item.id);
    const ext = file?.ext ?? "";
    const stem = ext && next.toLowerCase().endsWith(`.${ext}`) ? next.slice(0, -(ext.length + 1)) : next;
    void run(async () => {
      await renameFile(item.id, stem);
      say(`Renamed to ${next}.`);
    }, "Could not rename that file.");
  }

  function newFolder() {
    const taken = folders.filter((f) => parentOf(f) === folder).map(leafOf);
    const leaf = freeName("New folder", taken, "move");
    const path = joinFolder(folder, leaf);
    void run(async () => {
      await createFolder(path);
      setRenameRequest({ key: `d${path}`, nonce: Date.now() });
    }, "Could not create that folder.");
  }

  const depth = folder ? folder.split("/").length : 0;
  const allowPaste =
    !searching &&
    !!clipNow &&
    folderPasteTargetOk(clipNow.data.folders, folder) &&
    (clipNow.data.folders.length === 0 || depth < 8);
  const pct = usage && usage.quota > 0 ? Math.min(100, (usage.used / usage.quota) * 100) : 0;
  const serverUnfinished = (unfinishedQ.data ?? []).filter((u) => !uploads.some((x) => x.uploadId === u.id));

  return (
    <div data-testid="my-files" className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", PHONE_TAPS)}>
      <div className="flex shrink-0 flex-wrap items-end gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">My Files</h1>
          <p className="mt-1 text-sm text-muted">Only you can see these. Stored encrypted on the shop server.</p>
        </div>
        {usage ? (
          <div className="ml-auto w-full max-w-xs" data-testid="cubby-usage">
            <div className="flex justify-between gap-3 text-xs text-muted">
              <span>
                {formatBytes(usage.used)} of {formatBytes(usage.quota)}
              </span>
              <span>
                {usage.files} file{usage.files === 1 ? "" : "s"}
              </span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-raised">
              <div className={cn("h-full rounded-full", pct > 90 ? "bg-danger" : "bg-primary")} style={{ width: `${pct}%` }} />
            </div>
            {usage.trashBytes > 0 ? (
              <p className="mt-1 text-[11px] text-muted" data-testid="cubby-usage-trash">
                Trash still counts ({formatBytes(usage.trashBytes)}) until Delete forever.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
        <label className="relative flex min-w-0 flex-1 items-center sm:flex-none">
          <Search className="pointer-events-none absolute left-2 size-3.5 text-muted" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files and folders"
            aria-label="Search My Files"
            data-help="files-search"
            className="h-8 w-full rounded-sm border border-border bg-bg pl-7 pr-2 text-xs outline-none focus:border-primary sm:w-64"
          />
        </label>
      </div>

      {indexQ.error ? (
        <p className="mt-2 shrink-0 text-xs text-danger" role="alert">
          {errText(indexQ.error, "Could not load My Files from the office host.")}{" "}
          <button type="button" className="underline" onClick={() => void indexQ.refetch()}>
            Try again
          </button>
        </p>
      ) : null}

      <FileBrowser
        moduleId="my-files"
        testId="my-files-browser"
        helpNewFolder="files-newfolder"
        helpUpload="files-upload"
        pathTestId="cubby-crumbs"
        contentsTestId="cubby-files"
        className="mt-3"
        rootLabel="My Files"
        nodes={nodes}
        items={items}
        currentId={searching ? null : folder || null}
        onNavigate={(id) => {
          setFolder(id ?? "");
          setQuery("");
        }}
        canEdit
        allowNewFolder={!searching && depth < 8}
        allowUpload={!searching}
        allowPaste={allowPaste}
        rootDrop
        clipboardHint={clipNow ? `${clipNow.mode === "cut" ? "Cut" : "Copied"}: ${clipNow.label}` : null}
        lead={searching ? `Results for “${q}”` : undefined}
        emptyRoot={indexQ.isLoading ? "Loading your files…" : "Empty. Drop files here or use Upload."}
        emptyFolder="This folder is empty. Drop files here or use Upload."
        emptyLabel={searching ? (searchQ.isLoading ? "Searching…" : "Nothing matches.") : undefined}
        notice={notice}
        pending={busy}
        renameRequest={renameRequest}
        view={layout}
        onViewChange={(v) => {
          setLayout(v);
          try {
            window.localStorage.setItem(LAYOUT_KEY, v);
          } catch {
            // storage unavailable (private mode): fine
          }
        }}
        deleteDetail={() => "You can restore it from Trash. It still counts toward your space until you delete it forever."}
        onOpen={(item) => void openItem(item)}
        onItemIntent={(item) => {
          if (item.kind !== "file") return;
          const file = files.find((f) => f.id === item.id) ?? searchQ.data?.files.find((f) => f.id === item.id);
          if (!file) return;
          const kind = officeKindOf(file);
          if (kind !== "cell" && kind !== "word" && kind !== "slide") return;
          prefetchOfficeSession(kind, file.id);
        }}
        onDownload={downloadItems}
        onCut={(list) => toClip("cut", list)}
        onCopy={(list) => toClip("copy", list)}
        onPaste={() => clipNow && pasteClip(folder, clipNow)}
        onRename={renameItem}
        onDelete={remove}
        onNewFolder={newFolder}
        onUpload={() => inputRef.current?.click()}
        onTrash={() => setTrashOpen(true)}
        dragMime={DRAG}
        encodeDrag={(list) =>
          JSON.stringify({
            mode: "cut",
            label: list.length === 1 ? list[0].name : `${list.length} items`,
            data: {
              files: list.filter((i) => i.kind === "file").map((i) => ({ id: i.id, folder: files.find((f) => f.id === i.id)?.folder ?? "" })),
              folders: list.filter((i) => i.kind === "folder").map((i) => i.id),
            },
          } satisfies BrowserClip<FilesClip>)
        }
        onDropItem={(folderId, raw) => {
          try {
            pasteClip(folderId, JSON.parse(raw) as BrowserClip<FilesClip>);
          } catch {
            /* ignore a bad drag payload */
          }
        }}
        onDropFiles={(folderId, list) => {
          if (searching || folderId !== folder) return;
          addFiles(list, folder);
        }}
        trash={trashOpen ? <MyTrash onClose={() => setTrashOpen(false)} onNote={say} onChanged={refresh} /> : null}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          data-testid="cubby-file-input"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files, folder);
            e.target.value = "";
          }}
        />
      </FileBrowser>

      {uploads.length || serverUnfinished.length ? (
        <section className="mt-2 max-h-36 shrink-0 overflow-y-auto rounded-xl border border-border bg-surface p-3" data-testid="cubby-uploads">
          <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Uploads</h2>
          <ul className="space-y-2">
            {uploads.map((u) => {
              const pctU = u.file.size ? Math.floor((u.sent / u.file.size) * 100) : u.status === "done" ? 100 : 0;
              return (
                <li key={u.key} className="text-sm" data-testid="cubby-upload-row">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{u.file.name}</span>
                    <span className="text-xs text-muted">
                      {u.status === "done" ? "Done" : u.status === "error" ? "Failed" : u.status === "paused" ? "Paused" : u.status === "queued" ? "Waiting" : `${pctU}%`} · {formatBytes(u.sent)} of {formatBytes(u.file.size)}
                    </span>
                    {u.status === "uploading" ? (
                      <button type="button" className={btn} onClick={() => stopRef.current.add(u.key)}>
                        Pause
                      </button>
                    ) : null}
                    {u.status === "paused" || (u.status === "error" && u.uploadId) ? (
                      <button type="button" className={btn} onClick={() => patch(u.key, { status: "queued" })}>
                        Resume
                      </button>
                    ) : null}
                    {u.status !== "done" && u.status !== "uploading" ? (
                      <button
                        type="button"
                        className={btn}
                        onClick={() => {
                          if (u.uploadId) void cancelUpload(u.uploadId).catch(() => undefined).finally(refresh);
                          try {
                            window.localStorage.removeItem(resumeKey(userId, u.file, u.folder));
                          } catch {
                            // storage unavailable (private mode): fine
                          }
                          setUploads((cur) => cur.filter((x) => x.key !== u.key));
                        }}
                      >
                        Cancel
                      </button>
                    ) : null}
                    {u.status === "done" ? (
                      <button type="button" className={btn} onClick={() => setUploads((cur) => cur.filter((x) => x.key !== u.key))}>
                        Clear
                      </button>
                    ) : null}
                  </div>
                  {u.error ? <p className="mt-1 text-xs text-danger">{u.error}</p> : null}
                </li>
              );
            })}
            {serverUnfinished.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{displayName(u)}</span>
                <span className="text-xs text-muted">
                  Unfinished · {formatBytes(u.received)} of {formatBytes(u.size)}
                  {u.folder ? ` · ${u.folder}` : ""}
                </span>
                <button type="button" className={btn} onClick={() => inputRef.current?.click()} title="Pick the same file again to continue where it stopped">
                  Resume
                </button>
                <button type="button" className={btn} onClick={() => void run(() => cancelUpload(u.id), "Could not discard it.")}>
                  Discard
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {preview ? (
        <PreviewDialog
          preview={preview}
          onClose={() => setPreview(null)}
          onDownload={() => downloadItems([fileItem(preview.file, by, null, false)])}
          onEdit={
            preview.file.kind === "pdf"
              ? () => {
                  requestOfficeOpen("pdf", preview.file.id, preview.file.name);
                  setPreview(null);
                  void navigate({ to: officePath("pdf") });
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

function MyTrash({
  onClose,
  onNote,
  onChanged,
}: {
  onClose: () => void;
  onNote: (text: string, bad?: boolean) => void;
  onChanged: () => void;
}) {
  const list = useQuery({ queryKey: ["cubby-trash"], queryFn: cubbyTrash });
  const [sure, setSure] = useState<CubbyFile | null>(null);
  const [grant, setGrant] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = list.data?.files ?? [];
  const days = list.data?.days ?? 30;

  async function go(id: string, fn: () => Promise<unknown>, ok: string, fail: string) {
    setBusy(id);
    try {
      await fn();
      onChanged();
      void list.refetch();
      onNote(ok);
    } catch (err) {
      onNote(errText(err, fail), true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Trash" data-testid="cubby-trash">
      <div className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-md border border-border-strong bg-surface text-sm shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <Trash2 className="size-4 text-muted" />
          <p className="font-semibold">Trash</p>
          <p className="text-xs text-muted">Items are deleted for good after {days} days. Until then they still use your space.</p>
          <button type="button" aria-label="Close" className="ml-auto rounded-xs p-1 hover:bg-raised" onClick={onClose}>
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {list.isLoading ? <p className="p-4 text-muted">Loading…</p> : null}
          {list.error ? <p className="p-4 text-danger">{errText(list.error, "Could not load Trash.")}</p> : null}
          {!list.isLoading && !rows.length ? <p className="p-4 text-muted">Trash is empty.</p> : null}
          <ul>
            {rows.map((f) => (
              <li key={f.id} className="flex items-center gap-2 border-b border-border px-4 py-2" data-testid="cubby-trash-row">
                <TypeIcon file={f} className="size-4" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{displayName(f)}</p>
                  <p className="truncate text-[11px] text-muted">{f.folder || "My Files"} · {formatBytes(f.size)}</p>
                </div>
                <button
                  type="button"
                  disabled={busy === f.id}
                  onClick={() => void go(f.id, () => restoreFile(f.id), `Restored ${displayName(f)}.`, "Could not restore it.")}
                  className="flex h-8 items-center gap-1 rounded-sm border border-border bg-raised px-2 text-xs disabled:opacity-40"
                >
                  <RotateCcw className="size-3.5" /> Restore
                </button>
                <button
                  type="button"
                  disabled={busy === f.id}
                  onClick={() => setSure(f)}
                  className="h-8 rounded-sm border border-danger/30 bg-danger/15 px-2 text-xs text-danger hover:bg-danger/25 disabled:opacity-40"
                >
                  Delete forever
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {sure ? (
        <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Confirm permanent delete">
          <div className="w-full max-w-sm rounded-md border border-border-strong bg-surface p-4 text-sm shadow-2xl">
            <p className="font-semibold">Permanently delete {displayName(sure)}?</p>
            <p className="mt-1.5 text-xs text-muted">This cannot be undone. The space comes back on your quota.</p>
            <div className="mt-3">
              <MajorStepUp key={sure.id} action="myfiles.purge" scope={sure.id} onGrant={setGrant} idPrefix="cubby-purge" />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" autoFocus className="h-9 rounded-sm border border-border bg-raised px-3 text-sm" onClick={() => setSure(null)}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-purge"
                disabled={grant === null || busy === sure.id}
                className="h-9 rounded-sm border border-danger/30 bg-danger/15 px-3 text-sm text-danger hover:bg-danger/25 disabled:opacity-40"
                onClick={() => {
                  if (grant === null) return;
                  const file = sure;
                  const grantId = grant;
                  setSure(null);
                  setGrant(null);
                  void go(file.id, () => purgeMyFile({ data: { id: file.id, grantId } }), `Permanently deleted ${displayName(file)}.`, "Could not delete it.");
                }}
              >
                Delete forever
              </button>
            </div>
          </div>
        </PaneModal>
      ) : null}
    </PaneModal>
  );
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className={cn("flex max-h-full w-full flex-col rounded-xl border border-border bg-surface p-4", wide ? "max-w-5xl" : "max-w-md")} onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate font-display text-lg font-semibold tracking-tight">{title}</h2>
          <button type="button" className={btn} onClick={onClose}>
            Close
          </button>
        </div>
        {children}
      </div>
    </PaneModal>
  );
}

function PreviewDialog({
  preview,
  onClose,
  onDownload,
  onEdit,
}: {
  preview: Preview;
  onClose: () => void;
  onDownload: () => void;
  onEdit?: () => void;
}) {
  const { file, url, kind } = preview;
  return (
    <Modal title={displayName(file)} onClose={onClose} wide>
      <div className="mb-2 flex gap-2">
        <button type="button" className={btn} onClick={onDownload}>
          <Download className="size-3" aria-hidden /> Download
        </button>
        {onEdit ? (
          <button type="button" className={btn} onClick={onEdit}>
            Open in PDF editor
          </button>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-sm bg-bg" data-testid="cubby-preview">
        {kind === "image" ? <img src={url} alt={displayName(file)} className="max-h-[70vh] max-w-full object-contain" /> : null}
        {kind === "video" ? <video src={url} controls className="max-h-[70vh] max-w-full" /> : null}
        {kind === "audio" ? <audio src={url} controls className="w-full" /> : null}
        {kind === "pdf" || kind === "text" ? <iframe src={url} title={displayName(file)} className="h-[70vh] w-full border-0 bg-white" /> : null}
      </div>
    </Modal>
  );
}
