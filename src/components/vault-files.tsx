/**
 * Engineering drawing vault on the shared file browser.
 * Folder tree, checkout, and revision colors come from the vault adapter.
 * Check-out, locks, and step-up stay on the existing server calls.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { DrawingCompare } from "@/components/drawing-compare";
import { saveVaultDownload } from "@/components/drawing-download";
import { PaneModal } from "@/components/ui/pane-frame";
import { MajorStepUp } from "@/components/major-step-up";
import {
  FileBrowser,
  setBrowserClip,
  useBrowserClip,
  type BrowserClip,
  type BrowserItem,
  type BrowserMenuItem,
  type BrowserNode,
} from "@/components/file-browser";
import {
  cancelDrawingCheckout,
  changeVaultStructure,
  emptyDrawingTrash,
  listDrawingRegister,
  restoreDrawingRecord,
  saveDrawingFieldsFile,
} from "@/lib/engineering/api";
import { isEngineeringNotFound } from "@/lib/engineering/gate";
import { emptyTrashNote, vaultDeletePlan, vaultDeleteScope, type VaultDeletePlan } from "@/lib/engineering/folder-trash";
import { PREVIEW_MESSAGE } from "@/lib/engineering/preview-limits";
import { vaultShopScope } from "@/lib/engineering/step-scope";
import { drawingDeskControls, drawingLockOpen } from "@/lib/engineering/roles";
import type { DrawingListItem, DrawingRegister } from "@/lib/engineering/store";
import { comparable } from "@/lib/engineering/compare-pick";
import { clearCompareSlot, emptyCompareSlots, setCompareSlot, toggleComparePick } from "@/lib/engineering/compare-select";
import { vaultKind } from "@/lib/engineering/dwg-header";
import { VAULT_LEGEND, vaultEntries, vaultLevel, vaultRowLabel, vaultTree, type VaultTreeNode } from "@/lib/engineering/vault-browser";
import { UNKNOWN_USER, shopPersonLabel } from "@/lib/engineering/shop-person";
import { fileCaps } from "@/lib/file-module";

const GROUP = "engineering-vault";
const DRAG = "application/x-crok-vault";

export function UndoCheckoutConfirm({
  fileName,
  holderName,
  pending,
  onCancel,
  onConfirm,
}: {
  fileName: string;
  holderName: string;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <PaneModal
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal
      aria-label="Undo checkout"
      data-testid="undo-checkout-confirm"
    >
      <div className="w-full max-w-md rounded-sm border border-border bg-surface p-4 text-sm">
        <p className="font-semibold">Release checkout?</p>
        <p className="mt-1.5 text-xs text-muted">
          {fileName} is checked out by {holderName}. Releasing it does not create a new revision.
        </p>
        <div className="mt-3 flex items-center justify-end gap-2">
          <button type="button" className="h-8 rounded-sm border border-border px-2 text-xs" disabled={pending} onClick={onCancel}>
            Keep checkout
          </button>
          <button
            type="button"
            data-testid="confirm-undo-checkout"
            className="h-8 rounded-sm border border-border bg-raised px-2 text-xs"
            disabled={pending}
            onClick={onConfirm}
          >
            Release checkout
          </button>
        </div>
      </div>
    </PaneModal>
  );
}

function holderLabel(drawing: DrawingListItem): string {
  return shopPersonLabel(drawing.checkedOutByName) ?? UNKNOWN_USER;
}

type VaultClip = { files: string[]; folders: string[] };

function asNodes(nodes: VaultTreeNode[]): BrowserNode[] {
  return nodes.map((node) => ({
    id: node.id,
    name: node.name,
    locked: false,
    parentId: node.parentId,
    mine: node.mine,
    children: asNodes(node.children),
  }));
}

function fileItem(row: ReturnType<typeof vaultEntries>["files"][number], cut: boolean): BrowserItem {
  return {
    key: `file:${row.id}`,
    kind: "file",
    id: row.id,
    name: row.name,
    locked: false,
    type: row.type,
    size: row.size,
    sizeLabel: row.sizeLabel,
    at: row.at,
    by: row.by,
    status: row.status.text,
    statusWarn: row.status.tone === "warn" || row.status.tone === "danger",
    statusMark: row.status,
    revMark: row.rev,
    dim: row.dim,
    rail: row.rail,
    iconTone: row.dwg ? "accent" : null,
    versions: 0,
    childFolders: 0,
    fileCount: 0,
    cut,
  };
}

function folderItem(folder: { id: string; name: string; mine: boolean }, cut: boolean): BrowserItem {
  return {
    key: `folder:${folder.id}`,
    kind: "folder",
    id: folder.id,
    name: folder.name,
    locked: false,
    type: "",
    size: -1,
    sizeLabel: "",
    at: "",
    by: "",
    status: folder.mine ? "Checked out by you" : "",
    statusWarn: false,
    statusMark: folder.mine ? { text: "Checked out by you", tone: "info", icon: "user" } : null,
    versions: 0,
    childFolders: 0,
    fileCount: 0,
    cut,
  };
}

export function VaultFiles({
  register,
  filtering,
  folderId,
  expandedIds,
  onOpenFolder,
  onExpandedIds,
  onOpenFile,
  scrollMemory,
  onCheckout,
  onCheckIn,
  onForceUnlock,
  onDelete: _onDelete,
  onRename,
  onMove,
  onUpload,
  onNote,
  onChanged,
  onClearQuery,
  onCompare,
}: {
  register: DrawingRegister;
  filtering: boolean;
  folderId: string | null;
  expandedIds: readonly string[];
  onOpenFolder: (id: string | null) => void;
  onExpandedIds: (ids: string[]) => void;
  onOpenFile: (id: string, kind: "preview" | "detail") => void;
  scrollMemory: { path: string; locationKey?: string | null; ready: boolean } | null;
  onCheckout: (id: string) => void;
  onCheckIn: (id: string) => void;
  onForceUnlock: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (row: DrawingListItem) => void;
  onMove: (row: DrawingListItem) => void;
  onUpload: (folderId: string | null, files?: File[]) => void;
  onNote: (text: string, bad?: boolean) => void;
  onChanged: () => void;
  onClearQuery: () => void;
  onCompare: (drawing: DrawingListItem, slot: "a" | "b" | "with") => void;
}) {
  const [trashOpen, setTrashOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; nonce: number } | null>(null);
  const [undo, setUndo] = useState<{ id: string; fileName: string; holderName: string } | null>(null);
  const [compareSlots, setCompareSlots] = useState(emptyCompareSlots);
  const [compareOpen, setCompareOpen] = useState(false);
  const clip = useBrowserClip<VaultClip>(GROUP);
  const level = vaultLevel(register);
  const caps = fileCaps(level);

  const tree = useMemo(
    () => asNodes(vaultTree(register.folders, register.drawings, register.actorUserId)),
    [register],
  );
  const entries = useMemo(
    () =>
      vaultEntries({
        folders: register.folders,
        drawings: register.drawings,
        folderId,
        searching: filtering,
        actorUserId: register.actorUserId,
      }),
    [register, folderId, filtering],
  );
  const cutIds = new Set(clip?.mode === "cut" ? [...clip.data.files, ...clip.data.folders] : []);
  const items = [
    ...entries.folders.map((folder) => folderItem(folder, cutIds.has(folder.id))),
    ...entries.files.map((row) => fileItem(row, cutIds.has(row.id))),
  ];

  function say(text: string, bad = false) {
    setNotice({ text, bad, nonce: Date.now() });
    if (bad) onNote(text);
  }

  function planFor(list: BrowserItem[]): VaultDeletePlan {
    return vaultDeletePlan(
      list.map((item) => ({ kind: item.kind, id: item.id })),
      register.folders,
      register.drawings.map((row) => ({
        id: row.id,
        folderId: row.folderId,
        name: row.drawingNumber || row.title || row.filename || "File",
        checkedOut: drawingLockOpen(row.checkedOutBy, row.checkoutExpiresAt),
      })),
    );
  }

  async function commitTrash(
    pending: { requestFolderIds: string[]; requestFileIds: string[]; folderIds: string[] },
    grantId: string,
  ) {
    const ok = await run(async () => {
      const result = await changeVaultStructure({
        data: {
          op: "trashSelection",
          folderIds: pending.requestFolderIds,
          fileIds: pending.requestFileIds,
          grantId,
        },
      });
      if (result && typeof result === "object" && "error" in result) return result;
      return result;
    }, "Could not move that to Trash.");
    if (!ok || !folderId || !pending.folderIds.includes(folderId)) return;
    const gone = new Set(pending.folderIds);
    let next = register.folders.find((folder) => folder.id === folderId)?.parentId ?? null;
    while (next && gone.has(next)) next = register.folders.find((folder) => folder.id === next)?.parentId ?? null;
    onOpenFolder(next);
  }

  async function releaseCheckout(drawingId: string) {
    const ok = await run(() => cancelDrawingCheckout({ data: { drawingId } }), "Could not undo that checkout.");
    if (ok) setUndo(null);
  }

  async function run(work: () => Promise<unknown>, fail: string): Promise<boolean> {
    setBusy(true);
    try {
      const result = await work();
      if (result && typeof result === "object" && "error" in result) {
        say("Not found", true);
        return false;
      }
      onChanged();
      return true;
    } catch (err) {
      say(err instanceof Error ? err.message : fail, true);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function drawingOf(item: BrowserItem | null): DrawingListItem | null {
    if (!item || item.kind !== "file") return null;
    return register.drawings.find((row) => row.id === item.id) ?? null;
  }

  function extraActions(one: BrowserItem | null): BrowserMenuItem[] {
    const drawing = drawingOf(one);
    const lockOpen = drawing ? drawingLockOpen(drawing.checkedOutBy, drawing.checkoutExpiresAt) : false;
    const controls = drawing
      ? drawingDeskControls({
          canChange: register.canChange,
          canIssue: register.canIssue,
          actorUserId: register.actorUserId,
          revisionStatus: drawing.revisionStatus,
          revisionAuthor: drawing.revisionAuthor,
          checkedOutBy: drawing.checkedOutBy,
          lockOpen,
        })
      : null;
    return [
      { label: "Check out", on: Boolean(controls?.checkout), act: () => drawing && onCheckout(drawing.id) },
      { label: "Check in", on: Boolean(controls?.checkIn), act: () => drawing && onCheckIn(drawing.id) },
      { label: "Revisions", on: Boolean(drawing), act: () => drawing && onOpenFile(drawing.id, "detail") },
    ];
  }

  function extraMenu(one: BrowserItem | null): BrowserMenuItem[] {
    const drawing = drawingOf(one);
    if (!drawing) return [];
    const lockOpen = drawingLockOpen(drawing.checkedOutBy, drawing.checkoutExpiresAt);
    const controls = drawingDeskControls({
      canChange: register.canChange,
      canIssue: register.canIssue,
      actorUserId: register.actorUserId,
      revisionStatus: drawing.revisionStatus,
      revisionAuthor: drawing.revisionAuthor,
      checkedOutBy: drawing.checkedOutBy,
      lockOpen,
    });
    const items: BrowserMenuItem[] = [];
    if (drawing.revisionId) items.push({ label: "Preview", on: true, act: () => onOpenFile(drawing.id, "preview") });
    if (drawing.revisionId && comparable(vaultKind(drawing.filename ?? ""))) {
      items.push(
        { label: "Compare with…", on: true, act: () => onCompare(drawing, "with") },
        { label: "Set as A", on: true, act: () => setCompareSlots((slots) => setCompareSlot(slots, drawing.id, "A")) },
        { label: "Set as B", on: true, act: () => setCompareSlots((slots) => setCompareSlot(slots, drawing.id, "B")) },
      );
    }
    if (controls.cancelCheckout) {
      items.push({
        label: "Undo checkout",
        on: true,
        act: () => {
          const mine = drawing.checkedOutBy === register.actorUserId;
          if (mine) {
            void releaseCheckout(drawing.id);
            return;
          }
          setUndo({
            id: drawing.id,
            fileName: vaultRowLabel({ drawingNumber: drawing.drawingNumber, title: drawing.title, filename: drawing.filename }),
            holderName: holderLabel(drawing),
          });
        },
      });
    }
    if (caps.rename) items.push({ label: "Edit properties", on: true, act: () => onRename(drawing) });
    if (caps.move) items.push({ label: "Move to folder", on: true, act: () => onMove(drawing) });
    if (controls.forceUnlock) items.push({ label: "Force unlock", on: true, act: () => onForceUnlock(drawing.id) });
    return items;
  }

  async function download(list: BrowserItem[]) {
    const files = list.filter((item) => item.kind === "file");
    for (const item of files) {
      const drawing = drawingOf(item);
      if (!drawing?.revisionId) {
        say(PREVIEW_MESSAGE.missing_file, true);
        return;
      }
      try {
        await saveVaultDownload(drawing.id, drawing.revisionId, false);
      } catch (err) {
        say(err instanceof Error ? err.message : "Could not download.", true);
        return;
      }
    }
  }

  function toClip(mode: "cut" | "copy", list: BrowserItem[]) {
    const data: VaultClip = {
      files: list.filter((item) => item.kind === "file").map((item) => item.id),
      folders: list.filter((item) => item.kind === "folder").map((item) => item.id),
    };
    const label = list.length === 1 ? list[0].name : `${list.length} items`;
    setBrowserClip(GROUP, { mode, label, data });
    say(`${mode === "cut" ? "Cut" : "Copied"} ${label}.`);
  }

  async function moveTo(target: string | null, data: VaultClip) {
    for (const id of data.files) {
      await saveDrawingFieldsFile({ data: { drawingId: id, folderId: target } });
    }
    for (const id of data.folders) {
      if (id === target) continue;
      await changeVaultStructure({ data: { op: "moveFolder", folderId: id, parentId: target, grantId: "" } });
    }
  }

  const pickable = new Set(
    register.drawings
      .filter((row) => row.revisionId && comparable(vaultKind(row.filename ?? "")))
      .map((row) => row.id),
  );
  const drawingName = (id: string | null) => {
    if (!id) return undefined;
    const drawing = register.drawings.find((row) => row.id === id);
    return drawing
      ? vaultRowLabel({ drawingNumber: drawing.drawingNumber, title: drawing.title, filename: drawing.filename })
      : undefined;
  };
  if (compareOpen && compareSlots.a && compareSlots.b) {
    const left = register.drawings.find((row) => row.id === compareSlots.a);
    const right = register.drawings.find((row) => row.id === compareSlots.b);
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <DrawingCompare
          leftDrawingId={compareSlots.a}
          leftRevisionId={left?.revisionId ?? undefined}
          rightDrawingId={compareSlots.b}
          rightRevisionId={right?.revisionId ?? undefined}
          onBack={() => setCompareOpen(false)}
        />
      </div>
    );
  }

  return (
    <>
    <FileBrowser
      moduleId="engineering"
      testId="vault-files"
      helpStatus="drawing-register"
      rootLabel="Library"
      nodes={tree}
      items={items}
      currentId={filtering ? null : folderId}
      expandedIds={expandedIds}
      onExpandedIdsChange={onExpandedIds}
      scrollMemory={scrollMemory}
      scrollFrame
      onNavigate={(id) => {
        onOpenFolder(id);
        onClearQuery();
      }}
      canEdit={caps.trash}
      allowNewFolder={caps.newFolder && !filtering}
      allowUpload={caps.upload && !filtering}
      allowPaste={Boolean(caps.move && clip && !filtering)}
      allowCopy={false}
      allowTrash={caps.restore}
      hideDisabledMenu
      rowMenuButton
      compareSelect={{
        aId: compareSlots.a,
        bId: compareSlots.b,
        aLabel: drawingName(compareSlots.a),
        bLabel: drawingName(compareSlots.b),
        pickable: (id) => pickable.has(id),
        onToggle: (id) => setCompareSlots((slots) => toggleComparePick(slots, id)),
        onClear: (slot) => setCompareSlots((slots) => clearCompareSlot(slots, slot)),
        onOpen: () => {
          if (compareSlots.a && compareSlots.b) setCompareOpen(true);
        },
      }}
      revColumn
      legend={VAULT_LEGEND}
      rootDrop
      viewOnly={!caps.trash}
      clipboardHint={clip ? `${clip.mode === "cut" ? "Cut" : "Copied"}: ${clip.label}` : null}
      lead={filtering ? "Results" : undefined}
      emptyRoot="No files yet."
      emptyFolder="This folder is empty."
      emptyLabel={filtering ? "Nothing matches." : undefined}
      notice={notice}
      pending={busy}
      className="min-h-0 flex-1"
      deleteDetail={(list) => {
        const plan = planFor(list);
        const tail = "It moves to Trash. An admin can restore it.";
        return plan.emptyNote ? `${plan.emptyNote} ${tail}` : tail;
      }}
      deleteLines={(list) => planFor(list).lines.map((line) => `${line.kind === "folder" ? "Folder" : "File"} ${line.name}`)}
      deleteBlock={(list) => planFor(list).block}
      onOpen={(item) => {
        if (item.kind !== "file") return;
        const drawing = drawingOf(item);
        onOpenFile(item.id, drawing?.revisionId ? "preview" : "detail");
      }}
      onDownload={(list) => void download(list)}
      onCut={(list) => toClip("cut", list)}
      onCopy={(list) => toClip("copy", list)}
      onPaste={() => {
        if (!clip) return;
        void run(() => moveTo(folderId, clip.data), "Could not move that.");
      }}
      onPasteAt={(target) => {
        if (!clip) return;
        void run(() => moveTo(target, clip.data), "Could not move that.");
      }}
      onRename={(item, name) => {
        const next = name.trim();
        if (!next || next === item.name) return;
        if (item.kind === "folder") {
          void run(
            () => changeVaultStructure({ data: { op: "renameFolder", folderId: item.id, name: next, grantId: "" } }),
            "Could not rename that folder.",
          );
          return;
        }
        void run(
          () => saveDrawingFieldsFile({ data: { drawingId: item.id, drawingNumber: next } }),
          "Could not rename that file.",
        );
      }}
      deleteStep={(list) => {
        const plan = planFor(list);
        if (!plan.requestFolderIds.length && !plan.requestFileIds.length) return null;
        return { action: "drawing.delete", scope: vaultDeleteScope(plan.requestFolderIds, plan.requestFileIds) };
      }}
      onDelete={(list, grantId = "") => {
        const plan = planFor(list);
        if (plan.block) {
          say(plan.block, true);
          return;
        }
        const pending = {
          requestFolderIds: plan.requestFolderIds,
          requestFileIds: plan.requestFileIds,
          folderIds: plan.folderIds,
        };
        if (!pending.requestFolderIds.length && !pending.requestFileIds.length) {
          say("Select a folder or a file to delete.", true);
          return;
        }
        void commitTrash(pending, grantId);
      }}
      onNewFolder={(parentId) => {
        const parent = parentId ?? null;
        const taken = new Set(
          register.folders.filter((folder) => (folder.parentId ?? null) === parent).map((folder) => folder.name),
        );
        let name = "New folder";
        let n = 2;
        while (taken.has(name)) {
          name = `New folder ${n}`;
          n += 1;
        }
        void run(
          () => changeVaultStructure({ data: { op: "addFolder", parentId: parent, name } }),
          "Could not create that folder.",
        );
      }}
      onUpload={(into) => onUpload(into ?? folderId)}
      onTrash={() => setTrashOpen(true)}
      dragMime={DRAG}
      encodeDrag={(list) =>
        JSON.stringify({
          mode: "cut",
          label: list.length === 1 ? list[0].name : `${list.length} items`,
          data: {
            files: list.filter((item) => item.kind === "file").map((item) => item.id),
            folders: list.filter((item) => item.kind === "folder").map((item) => item.id),
          },
        } satisfies BrowserClip<VaultClip>)
      }
      onDropItem={(target, raw) => {
        try {
          const clipNow = JSON.parse(raw) as BrowserClip<VaultClip>;
          void run(() => moveTo(target || null, clipNow.data), "Could not move that.");
        } catch {
          say("Could not move that.", true);
        }
      }}
      onDropFiles={(folder, files) => onUpload(folder || folderId, files)}
      extraActions={extraActions}
      extraMenu={extraMenu}
      trash={trashOpen ? <VaultTrash shopId={register.shopId} onClose={() => setTrashOpen(false)} onChanged={onChanged} onNote={say} /> : null}
    />
    {undo ? (
      <UndoCheckoutConfirm
        fileName={undo.fileName}
        holderName={undo.holderName}
        pending={busy}
        onCancel={() => setUndo(null)}
        onConfirm={() => void releaseCheckout(undo.id)}
      />
    ) : null}
    </>
  );
}

function VaultTrash({
  shopId,
  onClose,
  onChanged,
  onNote,
}: {
  shopId: string;
  onClose: () => void;
  onChanged: () => void;
  onNote: (text: string, bad?: boolean) => void;
}) {
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ["drawing-trash"],
    queryFn: () => listDrawingRegister({ data: { trash: true } }),
  });
  const [grant, setGrant] = useState<string | null>(null);
  const [mode, setMode] = useState<"restore" | "empty" | null>(null);
  const [pick, setPick] = useState<{ kind: "drawing" | "folder"; id: string } | null>(null);
  const open = list.data && !isEngineeringNotFound(list.data) ? list.data : null;
  const rows = open?.drawings ?? [];
  const folders = open?.folders ?? [];

  async function restore() {
    if (!pick || !grant) return;
    const result =
      pick.kind === "folder"
        ? await changeVaultStructure({ data: { op: "restoreFolder", folderId: pick.id, grantId: grant } })
        : await restoreDrawingRecord({ data: { drawingId: pick.id, grantId: grant } });
    if (result && typeof result === "object" && "error" in result) {
      onNote("Not found", true);
      return;
    }
    setGrant(null);
    setMode(null);
    setPick(null);
    onChanged();
    void client.invalidateQueries({ queryKey: ["drawing-trash"] });
    onNote("Restored.");
  }

  async function empty() {
    if (!grant) return;
    const result = await emptyDrawingTrash({ data: { grantId: grant } });
    setGrant(null);
    setMode(null);
    onChanged();
    void client.invalidateQueries({ queryKey: ["drawing-trash"] });
    onNote(emptyTrashNote(result));
  }

  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Trash" data-testid="vault-trash">
      <div className="flex max-h-[min(70vh,100%)] w-fit min-w-[min(22rem,calc(100%-2rem),calc(100vw-2rem))] max-w-lg flex-col rounded-md border border-border-strong bg-surface text-sm shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <p className="font-semibold">Trash</p>
          <button type="button" className="ml-auto h-8 rounded-sm border border-border px-2 text-xs" onClick={onClose}>
            Close
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {list.isLoading ? <li className="px-3 py-2 text-muted">Loading…</li> : null}
          {!list.isLoading && !rows.length && !folders.length ? <li className="px-3 py-2 text-muted">Trash is empty.</li> : null}
          {folders.map((row) => (
            <li key={`folder:${row.id}`} className="flex items-center gap-2 border-b border-border px-3 py-1.5" data-testid="vault-trash-folder">
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              <span className="text-xs text-muted">Folder</span>
              <button
                type="button"
                className="h-8 rounded-sm border border-border px-2 text-xs"
                onClick={() => {
                  setPick({ kind: "folder", id: row.id });
                  setMode("restore");
                  setGrant(null);
                }}
              >
                Restore
              </button>
            </li>
          ))}
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-2 border-b border-border px-3 py-1.5" data-testid="vault-trash-row">
              <span className="min-w-0 flex-1 truncate">{row.drawingNumber || row.title || "File"}</span>
              <button
                type="button"
                className="h-8 rounded-sm border border-border px-2 text-xs"
                onClick={() => {
                  setPick({ kind: "drawing", id: row.id });
                  setMode("restore");
                  setGrant(null);
                }}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
        <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-2">
          <button
            type="button"
            className="h-8 rounded-sm border border-danger/40 px-2 text-xs text-danger"
            onClick={() => {
              setMode("empty");
              setPick(null);
              setGrant(null);
            }}
          >
            Empty trash
          </button>
        </div>
        {mode ? (
          <div className="border-t border-border px-3 py-2">
            <MajorStepUp
              key={`${mode}:${pick?.kind ?? "none"}:${pick?.id ?? "all"}`}
              action={mode === "restore" ? "drawing.restore" : "drawing.purge"}
              scope={mode === "restore" ? (pick?.kind === "folder" ? `folder:${pick.id}` : (pick?.id ?? "")) : vaultShopScope(shopId)}
              idPrefix="vault-trash"
              onGrant={setGrant}
            />
            <button
              type="button"
              disabled={grant == null}
              className="mt-2 h-8 rounded-sm border border-border px-2 text-xs disabled:opacity-40"
              onClick={() => void (mode === "restore" ? restore() : empty()).catch((err) => onNote(err instanceof Error ? err.message : "Could not do that.", true))}
            >
              {mode === "restore" ? "Restore" : "Empty trash"}
            </button>
          </div>
        ) : null}
      </div>
    </PaneModal>
  );
}
