/**
 * Job files explorer. The screen (toolbar, tree, columns, selection) is
 * FileBrowser, shared with My Files. Job rules stay here: one folder level
 * under the job, check-in and check-out, and a clipboard that survives
 * switching jobs. Changes go through job-explorer.ts (auth + Job role).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { addJobFilePiece, checkInFieldFilePiece, moveFieldFile, readFieldFile, type FieldFile, type FieldJob } from "@/lib/field-jobs";
import { deleteSummary } from "@/lib/job-explorer-core";
import { browserBytes, browserType } from "@/lib/file-browser-core";
import { FileBrowser, setBrowserClip, useBrowserClip, type BrowserClip, type BrowserItem, type BrowserNode } from "@/components/file-browser";
import { JobTrash } from "@/components/job-trash";
import { deleteJobItems, jobFilesRights, newJobFolder, pasteJobItems, renameJobFile, renameJobFolder } from "@/lib/job-explorer";
import { fileToBase64 } from "@/lib/file-b64";

type JobClip = { jobId: number; fileIds: number[]; folderIds: number[] };
const GROUP = "job";

type Node = BrowserNode & { files: FieldFile[] };

function tree(job: FieldJob): Node[] {
  return job.folders.map((f) => ({
    id: String(f.id),
    name: f.name,
    locked: f.locked,
    parentId: null,
    files: f.files,
    children: f.children.map((c) => ({
      id: String(c.id),
      name: c.name,
      locked: Boolean(c.locked),
      parentId: String(f.id),
      files: c.files,
      children: [],
    })),
  }));
}

function find(nodes: Node[], id: string | null): Node | null {
  if (id == null) return null;
  for (const n of nodes) {
    if (n.id === id) return n;
    const c = n.children.find((k) => k.id === id) as Node | undefined;
    if (c) return c;
  }
  return null;
}

function countFiles(n: Node): number {
  return n.files.length + n.children.reduce((s, c) => s + (c as Node).files.length, 0);
}

function itemsFor(nodes: Node[], current: Node | null, clip: BrowserClip<JobClip> | null): BrowserItem[] {
  const folders = current ? (current.children as Node[]) : nodes;
  const out: BrowserItem[] = folders.map((n) => {
    const all = [...n.files, ...n.children.flatMap((c) => (c as Node).files)];
    const at = all.reduce((m, f) => (f.at > m ? f.at : m), "");
    const lockedChild = n.children.find((c) => c.locked);
    return {
      key: `d${n.id}`,
      kind: "folder",
      id: n.id,
      name: n.name,
      locked: n.locked,
      holdsLockedName: lockedChild?.name,
      type: "",
      size: -1,
      sizeLabel: countFiles(n) ? `${countFiles(n)} file${countFiles(n) === 1 ? "" : "s"}` : "",
      at,
      by: "",
      status: "",
      statusWarn: false,
      versions: 0,
      childFolders: n.children.length,
      fileCount: countFiles(n),
      cut: !!clip && clip.mode === "cut" && clip.data.folderIds.includes(Number(n.id)),
    };
  });
  if (current) {
    const groups = new Map<string, FieldFile[]>();
    for (const f of current.files) groups.set(f.filename.toLowerCase(), [...(groups.get(f.filename.toLowerCase()) ?? []), f]);
    for (const list of groups.values()) {
      const sorted = list.slice().sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
      const latest = sorted[0];
      out.push({
        kind: "file",
        key: `f${latest.id}`,
        id: String(latest.id),
        name: latest.filename,
        locked: false,
        type: browserType(latest.filename, latest.contentType),
        size: latest.size,
        sizeLabel: browserBytes(latest.size),
        at: latest.at,
        by: latest.by,
        status: latest.status === "out" ? `Out · ${latest.holder ?? ""}` : "In",
        statusWarn: latest.status === "out",
        versions: sorted.length,
        childFolders: 0,
        fileCount: 0,
        cut: !!clip && clip.mode === "cut" && clip.data.fileIds.includes(latest.id),
      });
    }
  }
  return out;
}

function blobOf(base64: string, type: string) {
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: type || "application/octet-stream" });
}

async function fetchFile(id: number) {
  const f = await readFieldFile({ data: { fileId: id } });
  return { name: f.filename, blob: blobOf(f.base64, f.contentType) };
}

function saveBlob(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function errText(e: unknown) {
  return e instanceof Error ? e.message : e && typeof e === "object" && "message" in e ? String(e.message) : "That did not work.";
}

export function JobExplorer({ job }: { job: FieldJob }) {
  const qc = useQueryClient();
  const rights = useQuery({ queryKey: ["job-files-rights"], queryFn: () => jobFilesRights(), staleTime: 60_000 });
  const canEdit = rights.data?.edit ?? false;
  const nodes = useMemo(() => tree(job), [job]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; nonce: number } | null>(null);
  const [renameRequest, setRenameRequest] = useState<{ key: string; nonce: number } | null>(null);
  const clipNow = useBrowserClip<JobClip>(GROUP);
  const uploadRef = useRef<HTMLInputElement>(null);
  const checkInRef = useRef<HTMLInputElement>(null);
  const checkInItem = useRef<BrowserItem | null>(null);

  useEffect(() => {
    setCurrentId(null);
  }, [job.id]);

  const current = find(nodes, currentId);
  useEffect(() => {
    if (currentId != null && !current) setCurrentId(null);
  }, [currentId, current]);

  const items = useMemo(() => itemsFor(nodes, current, clipNow), [nodes, current, clipNow]);
  const filesById = useMemo(() => {
    const map = new Map<number, FieldFile>();
    const walk = (list: Node[]) => {
      for (const n of list) {
        for (const f of n.files) map.set(f.id, f);
        walk(n.children as Node[]);
      }
    };
    walk(nodes);
    return map;
  }, [nodes]);

  const say = (text: string, bad?: boolean) => setNotice({ text, bad, nonce: Date.now() });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["field-job"] });
    void qc.invalidateQueries({ queryKey: ["my-jobs"] });
    void qc.invalidateQueries({ queryKey: ["field-jobs"] });
  };
  const run = useMutation({
    mutationFn: async (fn: () => Promise<string | void>) => fn(),
    onSuccess: (text) => {
      refresh();
      if (text) say(text);
    },
    onError: (e) => say(errText(e), true),
  });

  function idsOf(list: BrowserItem[], kind: "file" | "folder") {
    if (kind === "folder") return list.filter((i) => i.kind === "folder").map((i) => Number(i.id));
    return list.filter((i) => i.kind === "file").flatMap((i) => {
      const latest = filesById.get(Number(i.id));
      if (!latest || !current) return [Number(i.id)];
      return current.files.filter((f) => f.filename.toLowerCase() === latest.filename.toLowerCase()).map((f) => f.id);
    });
  }

  function toClip(mode: "cut" | "copy", list: BrowserItem[]) {
    if (!list.length) return;
    if (mode === "cut" && list.some((i) => i.kind === "folder" && i.locked)) {
      say("Fixed folders can be copied, not cut.", true);
      return;
    }
    const data: JobClip = { jobId: job.id, fileIds: idsOf(list, "file"), folderIds: idsOf(list, "folder") };
    const label = list.length === 1 ? list[0].name : `${list.length} items`;
    setBrowserClip(GROUP, { mode, label, data });
    say(`${mode === "cut" ? "Cut" : "Copied"} ${label}. Open a folder and paste.`);
  }

  function paste(targetFolderId: number | null = currentId == null ? null : Number(currentId), src: BrowserClip<JobClip> | null = clipNow) {
    if (!src) return;
    run.mutate(async () => {
      await pasteJobItems({
        data: { mode: src.mode, fileIds: src.data.fileIds, folderIds: src.data.folderIds, targetJobId: job.id, targetFolderId },
      });
      if (src.mode === "cut") setBrowserClip(GROUP, null);
      return `${src.mode === "cut" ? "Moved" : "Pasted"} ${src.label}.`;
    });
  }

  function remove(list: BrowserItem[]) {
    run.mutate(async () => {
      await deleteJobItems({ data: { fileIds: idsOf(list, "file"), folderIds: idsOf(list, "folder") } });
      return `Deleted ${list.length === 1 ? list[0].name : `${list.length} items`}.`;
    });
  }

  function rename(item: BrowserItem, name: string) {
    const next = name.trim();
    if (!next || next === item.name) return;
    run.mutate(async () => {
      if (item.kind === "file") await renameJobFile({ data: { fileIds: idsOf([item], "file"), name: next } });
      else await renameJobFolder({ data: { folderId: Number(item.id), name: next } });
      return `Renamed to ${next}.`;
    });
  }

  function newFolder() {
    if (current?.parentId != null) return;
    run.mutate(async () => {
      const r = await newJobFolder({ data: { jobId: job.id, parentId: currentId == null ? null : Number(currentId), name: "New folder" } });
      setRenameRequest({ key: `d${r.id}`, nonce: Date.now() });
    });
  }

  async function upload(list: File[]) {
    if (currentId == null) return;
    const folderId = Number(currentId);
    run.mutate(async () => {
      for (const file of list) {
        if (file.size > 100 * 1024 * 1024) throw new Error("100 MB max per file.");
        const slice = 1_200_000;
        const pieces = Math.max(1, Math.ceil(file.size / slice));
        const uploadId = (Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2)).replace(/[^a-z0-9]/g, "").slice(0, 24);
        let offset = 0;
        for (let i = 0; i < pieces; i += 1) {
          const blob = file.slice(offset, Math.min(file.size, offset + slice));
          say(`Uploading ${file.name} ${i + 1}/${pieces}`);
          await addJobFilePiece({
            data: {
              uploadId,
              jobId: job.id,
              folderId,
              filename: file.name,
              contentType: file.type || "application/octet-stream",
              offset,
              total: file.size,
              base64: await fileToBase64(new File([blob], file.name)),
              done: i + 1 === pieces,
            },
          });
          offset += blob.size;
        }
      }
      return list.length === 1 ? `${list[0].name} added.` : `${list.length} files added.`;
    });
  }

  function checkOut(item: BrowserItem) {
    run.mutate(async () => {
      const got = await fetchFile(Number(item.id));
      saveBlob(got.name, got.blob);
      await moveFieldFile({ data: { fileId: Number(item.id), take: true } });
      return `${item.name} is checked out to you.`;
    });
  }

  function checkIn(item: BrowserItem, picked: File) {
    run.mutate(async () => {
      const slice = 900_000;
      const uploadId = (Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2)).replace(/[^a-z0-9]/g, "").slice(0, 24);
      let offset = 0;
      while (offset < picked.size) {
        const blob = picked.slice(offset, Math.min(picked.size, offset + slice));
        const next = offset + blob.size;
        await checkInFieldFilePiece({
          data: {
            fileId: Number(item.id),
            uploadId,
            filename: picked.name,
            contentType: picked.type || "application/octet-stream",
            offset,
            total: picked.size,
            base64: await fileToBase64(new File([blob], picked.name)),
            done: next >= picked.size,
          },
        });
        offset = next;
      }
      return `${picked.name} checked in.`;
    });
  }

  async function open(item: BrowserItem) {
    if (item.kind === "folder") return;
    try {
      const f = await fetchFile(Number(item.id));
      const url = URL.createObjectURL(f.blob);
      const w = window.open(url, "_blank", "noopener");
      if (!w) saveBlob(f.name, f.blob);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      say(errText(e), true);
    }
  }

  function download(files: BrowserItem[]) {
    run.mutate(async () => {
      for (const f of files) {
        const got = await fetchFile(Number(f.id));
        saveBlob(got.name, got.blob);
      }
      return files.length ? `${files.length} downloaded.` : undefined;
    });
  }

  const parentIsTop = current?.parentId == null;
  const allowPaste =
    !!clipNow &&
    (clipNow.data.fileIds.length === 0 || currentId != null) &&
    (clipNow.data.folderIds.length === 0 || parentIsTop);

  return (
    <FileBrowser
      testId="job-explorer"
      helpRoot="job-folders"
      helpUpload="job-add-files"
      helpStatus="job-checkout"
      className="mt-3 min-h-[28rem] lg:min-h-0"
      rootLabel={`Job ${job.number}`}
      nodes={nodes}
      items={items}
      currentId={currentId}
      onNavigate={setCurrentId}
      canEdit={canEdit}
      allowNewFolder={parentIsTop}
      allowUpload={currentId != null}
      allowPaste={allowPaste}
      clipboardHint={
        clipNow ? `${clipNow.mode === "cut" ? "Cut" : "Copied"}: ${clipNow.label}${clipNow.data.jobId !== job.id ? " (other job)" : ""}` : null
      }
      viewOnly={!canEdit && !!rights.data}
      notice={notice}
      pending={run.isPending}
      resetKey={job.id}
      renameRequest={renameRequest}
      deleteDetail={(list) => {
        const summary = deleteSummary({
          folders: list.filter((i) => i.kind === "folder").length,
          subfolders: list.reduce((n, i) => n + (i.kind === "folder" ? i.childFolders : 0), 0),
          files: list.reduce((n, i) => n + (i.kind === "folder" ? i.fileCount : 0), 0),
        });
        const versions = list.some((i) => i.kind === "file" && i.versions > 1) ? "Every version of each file is removed. " : "";
        return `${summary} ${versions}You can restore it from Trash.`.replace(/\s+/g, " ").trim();
      }}
      onOpen={(item) => void open(item)}
      onDownload={download}
      onCut={(list) => toClip("cut", list)}
      onCopy={(list) => toClip("copy", list)}
      onPaste={() => paste()}
      onRename={rename}
      onDelete={remove}
      onNewFolder={newFolder}
      onUpload={() => uploadRef.current?.click()}
      onTrash={() => setTrashOpen(true)}
      dragMime="application/x-crok-job-items"
      encodeDrag={(list) =>
        JSON.stringify({
          mode: "cut",
          label: list.length === 1 ? list[0].name : `${list.length} items`,
          data: { jobId: job.id, fileIds: idsOf(list, "file"), folderIds: idsOf(list, "folder") } satisfies JobClip,
        } satisfies BrowserClip<JobClip>)
      }
      onDropItem={(folderId, raw) => {
        try {
          const src = JSON.parse(raw) as BrowserClip<JobClip>;
          if (src.data.folderIds.includes(Number(folderId))) return;
          paste(Number(folderId), src);
        } catch {
          /* ignore a bad drag payload */
        }
      }}
      onDropFiles={(folderId, list) => {
        if (folderId !== currentId) return;
        void upload(list);
      }}
      extraMenu={(one) => {
        if (!one || one.kind !== "file") return [];
        const f = filesById.get(Number(one.id));
        if (!f) return [];
        const out: { label: string; on: boolean; act: () => void }[] = [];
        if (f.status === "in") out.push({ label: "Check out", on: true, act: () => checkOut(one) });
        if (f.status === "out" && f.mine) {
          out.push({
            label: "Check in…",
            on: true,
            act: () => {
              checkInItem.current = one;
              checkInRef.current?.click();
            },
          });
        }
        return out;
      }}
      trash={
        trashOpen ? (
          <JobTrash
            jobId={job.id}
            canEdit={canEdit}
            canPurge={Boolean(rights.data?.purge)}
            days={rights.data?.trashDays ?? 30}
            shopId={rights.data?.shopId ?? ""}
            onClose={() => setTrashOpen(false)}
            onChanged={(text, bad) => say(text, bad)}
          />
        ) : null
      }
    >
      <input
        ref={uploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const l = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (l.length) void upload(l);
        }}
      />
      <input
        ref={checkInRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          const item = checkInItem.current;
          if (f && item) checkIn(item, f);
        }}
      />
    </FileBrowser>
  );
}
