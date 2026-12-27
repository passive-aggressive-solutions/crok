import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { DeviceStamp } from "@/components/device-stamp";
import { VaultCompareTab } from "@/components/vault-compare-tab";
import { DrawingPreview } from "@/components/drawing-preview";
import { UndoCheckoutConfirm, VaultFiles } from "@/components/vault-files";
import { MajorStepUp } from "@/components/major-step-up";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { StepUpButton } from "@/components/step-up-button";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { formatDropExpiry } from "@/lib/clock-time";
import {
  approveDrawingRevision,
  cancelDrawingCheckout,
  checkInDrawingFile,
  checkoutDrawingFile,
  commitDrawingPurge,
  deleteDrawingRecord,
  downloadDrawingFile,
  forceUnlockDrawingFile,
  getDrawingHistory,
  getVaultSettings,
  issueDrawingRevision,
  changeVaultStructure,
  clearLoadtestDrawings,
  listDrawingRegister,
  previewDrawingFile,
  previewDrawingPurge,
  readVaultStructureFile,
  restoreDrawingRecord,
  saveDrawingFieldsFile,
  saveVaultSettingsFile,
  searchVaultHoldTargets,
  setVaultHoldFile,
  submitDrawingForReview,
} from "@/lib/engineering/api";
import { DrawingAdd } from "@/components/drawing-add";
import { VAULT_TITLE, VaultIcon } from "@/components/vault-icon";
import { saveVaultDownload } from "@/components/drawing-download";
import { DrawingImportPanel } from "@/components/drawing-import";
import { TitleMapPanel } from "@/components/drawing-title-map";
import { VaultStructurePanel } from "@/components/vault-structure";
import { checkInConfirm, checkInTypeError, foreignDrawingNumber } from "@/lib/engineering/checkout-name";
import { vaultKind } from "@/lib/engineering/dwg-header";
import { DEFAULT_BLOCKED_EXTENSIONS, normalizeBlockedExtensions } from "@/lib/engineering/file-type";
import { asHistory, isEngineeringNotFound } from "@/lib/engineering/gate";
import { PREVIEW_MESSAGE } from "@/lib/engineering/preview-limits";
import type { PreviewResult } from "@/lib/engineering/preview";
import { PaneModal } from "@/components/ui/pane-frame";
import { cn } from "@/lib/cn";
import { drawingDeskControls, drawingLockOpen } from "@/lib/engineering/roles";
import { vaultShopScope } from "@/lib/engineering/step-scope";
import { UNKNOWN_USER, shopPersonLabel } from "@/lib/engineering/shop-person";
import type { DrawingListItem, DrawingRegister } from "@/lib/engineering/store";
import {
  deskTabClass,
  engineeringTabs,
  pickSection,
  pickTop,
  readSettingsSection,
  writeSettingsSection,
  type EngineeringSearch,
  type EngineeringSection,
  type EngineeringTop,
} from "@/lib/engineering/desk-tabs";
import {
  canonicalVaultPath,
  expandedForPath,
  folderPathIds,
  parseVaultIdList,
  vaultBackAction,
  vaultFolderPath,
  withVaultLibraryFields,
} from "@/lib/engineering/vault-library-nav";

function EngTab({
  selected,
  testId,
  onClick,
  children,
}: {
  selected: boolean;
  testId: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      id={testId}
      aria-selected={selected}
      data-testid={testId}
      className={deskTabClass(selected)}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const EXPIRY = [
  ["off", "Off", null],
  ["1h", "1 hour", 3600],
  ["1d", "1 day", 86400],
  ["7d", "7 days", 604800],
  ["30d", "30 days", 2592000],
  ["90d", "90 days", 7776000],
] as const;

function expiryKey(seconds: number | null): string {
  const hit = EXPIRY.find((row) => row[2] === seconds);
  return hit ? hit[0] : "7d";
}

const STATUSES = ["", "draft", "review", "approved", "issued", "superseded"] as const;

function openedRegister(data: { status: 404; error: "not_found" } | DrawingRegister | undefined): DrawingRegister | null {
  if (!data || isEngineeringNotFound(data)) return null;
  return data;
}

export function EngineeringDesk({
  search,
  onSearch,
  locationKey = null,
}: {
  search: EngineeringSearch;
  onSearch: (next: EngineeringSearch, mode?: "push" | "replace") => void;
  locationKey?: string | null;
}) {
  const [remembered, setRemembered] = useState<EngineeringSection | null>(null);
  const [memoryReady, setMemoryReady] = useState(false);
  useEffect(() => {
    setRemembered(readSettingsSection(window.localStorage));
    setMemoryReady(true);
  }, []);
  const [fieldJobId, setFieldJobId] = useState("");
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("");
  const [checkout, setCheckout] = useState<"any" | "out" | "mine">(search.checkout ?? "any");
  const [q, setQ] = useState("");
  useEffect(() => {
    setCheckout(search.checkout ?? "any");
  }, [search.checkout]);
  const register = useQuery({
    queryKey: ["drawing-register", fieldJobId, status, checkout, q],
    queryFn: () =>
      listDrawingRegister({
        data: {
          fieldJobId: fieldJobId ? Number(fieldJobId) : null,
          status,
          checkout,
          mine: checkout === "mine",
          q,
        },
      }),
  });
  const missing = isEngineeringNotFound(register.data);
  const open = openedRegister(register.data);
  const viewOff = open?.canView === false;
  const { top: topTabs, settings: settingTabs } = engineeringTabs({
    canView: open ? viewOff !== true : true,
    canSettings: Boolean(open?.canSettings),
    canIssue: Boolean(open?.canIssue),
  });
  const top = pickTop(topTabs, search.tab);
  const section = top === "settings" ? pickSection(settingTabs, search.section, memoryReady ? remembered : null) : null;
  const settingsForViewer = viewOff === true && (top === "library" || top === "compare" || top == null);
  const settings = useQuery({
    queryKey: ["vault-settings"],
    queryFn: () => getVaultSettings(),
    enabled: (top === "settings" && section === "keep") || settingsForViewer,
  });
  useEffect(() => {
    if (!open || !memoryReady || !top) return;
    const next: EngineeringSearch =
      top === "settings" && section
        ? { tab: "settings", section }
        : top === "compare"
          ? {
              tab: "compare",
              ...(search.compareA ? { compareA: search.compareA } : {}),
              ...(search.compareB ? { compareB: search.compareB } : {}),
              ...(search.compareARev ? { compareARev: search.compareARev } : {}),
              ...(search.compareBRev ? { compareBRev: search.compareBRev } : {}),
            }
          : checkout !== "any"
            ? withVaultLibraryFields({ ...search, tab: "library", checkout, section: undefined }, {})
            : withVaultLibraryFields({ ...search, tab: undefined, section: undefined, checkout: undefined }, {});
    if (search.tab === next.tab && search.section === next.section && search.folder === next.folder && search.file === next.file && search.view === next.view && search.expand === next.expand && search.checkout === next.checkout) return;
    onSearch(next);
  }, [open, memoryReady, top, section, checkout, search, onSearch]);
  useEffect(() => {
    if (!memoryReady || top !== "settings" || !section) return;
    writeSettingsSection(window.localStorage, section);
  }, [memoryReady, top, section]);
  function chooseTop(id: EngineeringTop) {
    if (id === "compare") {
      onSearch({ tab: "compare" });
      return;
    }
    if (id === "library") {
      setCheckout("any");
      const next = withVaultLibraryFields(search, {});
      delete next.tab;
      delete next.section;
      delete next.checkout;
      onSearch(next);
      return;
    }
    const next = pickSection(settingTabs, search.section, readSettingsSection(window.localStorage));
    if (!next) return;
    writeSettingsSection(window.localStorage, next);
    setRemembered(next);
    onSearch({ tab: "settings", section: next });
  }
  function chooseSection(id: EngineeringSection) {
    writeSettingsSection(window.localStorage, id);
    setRemembered(id);
    onSearch({ tab: "settings", section: id });
  }
  if (missing) {
    return <p className="p-4 text-sm text-muted">Not found</p>;
  }
  const show = (id: string) => topTabs.some((row) => row.id === id) || settingTabs.some((row) => row.id === id);
  const libraryList = top === "library" && !search.file;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pl-2 sm:pl-4" data-testid="engineering-desk">
      <div className="flex min-w-0 shrink-0 flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <h1 className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight" data-testid="vault-title">
          <VaultIcon className="size-5 shrink-0" />
          {VAULT_TITLE}
        </h1>
        <div role="tablist" aria-label={VAULT_TITLE} className="flex min-w-0 flex-wrap items-end justify-end gap-1" data-testid="engineering-tabs">
          {show("library") ? (
            <EngTab selected={top === "library"} testId="engineering-tab-drawings" onClick={() => chooseTop("library")}>
              Library
            </EngTab>
          ) : null}
          {show("compare") ? (
            <EngTab selected={top === "compare"} testId="engineering-tab-compare" onClick={() => chooseTop("compare")}>
              Compare
            </EngTab>
          ) : null}
          {show("settings") ? (
            <button
              type="button"
              role="tab"
              id="engineering-tab-settings"
              aria-selected={top === "settings"}
              data-testid="engineering-tab-settings"
              data-help="vault-settings"
              className={deskTabClass(top === "settings")}
              onClick={() => chooseTop("settings")}
            >
              Settings
            </button>
          ) : null}
        </div>
      </div>
      {top === "settings" ? (
        <div role="tablist" aria-label={`${VAULT_TITLE} settings`} className="mt-1 flex min-w-0 shrink-0 flex-wrap justify-end gap-1" data-testid="engineering-settings-tabs">
          {show("keep") ? (
            <EngTab selected={section === "keep"} testId="engineering-tab-keep" onClick={() => chooseSection("keep")}>
              Keep
            </EngTab>
          ) : null}
          {show("holds") ? (
            <EngTab selected={section === "holds"} testId="engineering-tab-holds" onClick={() => chooseSection("holds")}>
              Holds
            </EngTab>
          ) : null}
          {show("purge") ? (
            <EngTab selected={section === "purge"} testId="engineering-tab-purge" onClick={() => chooseSection("purge")}>
              Purge
            </EngTab>
          ) : null}
          {show("import") ? (
            <EngTab selected={section === "import"} testId="engineering-tab-import" onClick={() => chooseSection("import")}>
              Import
            </EngTab>
          ) : null}
          {show("structure") ? (
            <EngTab selected={section === "structure"} testId="engineering-tab-structure" onClick={() => chooseSection("structure")}>
              Structure
            </EngTab>
          ) : null}
          {show("title") ? (
            <EngTab selected={section === "title"} testId="engineering-tab-title" onClick={() => chooseSection("title")}>
              Title block
            </EngTab>
          ) : null}
        </div>
      ) : null}
      <div
        className={cn("min-w-0 pt-3", libraryList && "flex min-h-0 flex-1 flex-col overflow-hidden")}
        data-vault-library-scroll={libraryList ? "" : undefined}
      >
        {top === "library" && open?.canView !== false ? (
          <DrawingRegisterPane
            loading={register.isLoading}
            error={register.isError}
            register={open}
            fieldJobId={fieldJobId}
            status={status}
            checkout={checkout}
            q={q}
            onJob={setFieldJobId}
            onStatus={setStatus}
            onCheckout={(value) => {
              setCheckout(value);
              const next = withVaultLibraryFields(search, {});
              delete next.section;
              if (value === "any") {
                delete next.tab;
                delete next.checkout;
              } else {
                next.tab = "library";
                next.checkout = value;
              }
              onSearch(next);
            }}
            onQuery={setQ}
            search={search}
            onSearch={onSearch}
            locationKey={locationKey}
            onCompare={(drawing, slot) => {
              const revision = drawing.revisionId ?? undefined;
              const currentA = search.compareA;
              const currentB = search.compareB;
              if (slot === "b") {
                onSearch({ tab: "compare", compareA: currentA, compareARev: search.compareARev, compareB: drawing.id, compareBRev: revision });
                return;
              }
              if (slot === "a") {
                onSearch({ tab: "compare", compareA: drawing.id, compareARev: revision, compareB: currentB, compareBRev: search.compareBRev });
                return;
              }
              onSearch({
                tab: "compare",
                compareA: drawing.id,
                compareARev: revision,
                compareB: currentB && currentB !== drawing.id ? currentB : undefined,
                compareBRev: currentB && currentB !== drawing.id ? search.compareBRev : undefined,
              });
            }}
          />
        ) : null}
        {top === "compare" && open?.canView !== false ? (
          <VaultCompareTab
            key={`${search.compareA ?? ""}:${search.compareARev ?? ""}:${search.compareB ?? ""}:${search.compareBRev ?? ""}`}
            initialA={search.compareA ? { drawingId: search.compareA, revisionId: search.compareARev } : {}}
            initialB={search.compareB ? { drawingId: search.compareB, revisionId: search.compareBRev } : {}}
            focus={search.compareA && !search.compareB ? "B" : "A"}
          />
        ) : null}
        {top === "settings" && section === "keep" && open?.canSettings && settings.isError ? <p className="text-sm text-danger">Could not load settings.</p> : null}
        {top === "settings" && section === "keep" && open?.canSettings && settings.data && !isEngineeringNotFound(settings.data) ? <KeepForm shopId={open.shopId} initial={settings.data} /> : null}
        {top === "settings" && section === "holds" && open?.canSettings ? <HoldsForm shopId={open.shopId} /> : null}
        {top === "settings" && section === "purge" && open?.canSettings ? <PurgeForm shopId={open.shopId} /> : null}
        {top === "settings" && section === "import" && open?.canIssue ? (
          <DrawingImportPanel initialFolderId={parseVaultIdList(search.folder).at(-1) ?? null} />
        ) : null}
        {top === "settings" && section === "structure" && open?.canIssue ? <VaultStructurePanel /> : null}
        {top === "settings" && section === "title" && open?.canSettings ? <TitleMapPanel /> : null}
      </div>
    </div>
  );
}

function DrawingRegisterPane({
  loading,
  error,
  register,
  fieldJobId,
  status,
  checkout,
  q,
  onJob,
  onStatus,
  onCheckout,
  onQuery,
  onCompare,
  search,
  onSearch,
  locationKey,
}: {
  loading: boolean;
  error: boolean;
  register: DrawingRegister | null;
  fieldJobId: string;
  status: (typeof STATUSES)[number];
  checkout: "any" | "out" | "mine";
  q: string;
  onJob: (value: string) => void;
  onStatus: (value: (typeof STATUSES)[number]) => void;
  onCheckout: (value: "any" | "out" | "mine") => void;
  onQuery: (value: string) => void;
  onCompare: (drawing: DrawingListItem, slot: "a" | "b" | "with") => void;
  search: EngineeringSearch;
  onSearch: (next: EngineeringSearch, mode?: "push" | "replace") => void;
  locationKey: string | null;
}) {
  const qc = useQueryClient();
  const fileId = search.file ?? null;
  const previewing = Boolean(fileId) && search.view === "preview";
  const storedPath = parseVaultIdList(search.folder);
  const path = register ? canonicalVaultPath(register.folders, storedPath) : storedPath;
  const folderId = path.at(-1) ?? null;
  const expandedIds = expandedForPath(path, parseVaultIdList(search.expand));
  const [adding, setAdding] = useState<string | null | false>(false);
  const [dropFiles, setDropFiles] = useState<File[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [checkInId, setCheckInId] = useState<string | null>(null);
  const [unlockId, setUnlockId] = useState<string | null>(null);
  const [editRow, setEditRow] = useState<DrawingListItem | null>(null);
  const [moveRow, setMoveRow] = useState<DrawingListItem | null>(null);
  const [stateRow, setStateRow] = useState<DrawingListItem | null>(null);
  const [folderAct, setFolderAct] = useState<{ id: string; name: string; kind: "rename" | "move" | "remove" } | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["drawing-register"] });
  const openRow = fileId && register ? (register.drawings.find((row) => row.id === fileId) ?? null) : null;
  const previewQuery = useQuery({
    queryKey: ["drawing-preview-open", fileId, openRow?.revisionId ?? ""],
    enabled: Boolean(previewing && fileId && openRow?.revisionId),
    queryFn: async () => {
      const result = await previewDrawingFile({
        data: { drawingId: fileId!, revisionId: openRow?.revisionId ?? undefined },
      });
      if (isEngineeringNotFound(result) || !result || typeof result !== "object" || !("drawingId" in result)) {
        throw new Error("Preview is not available.");
      }
      return result as PreviewResult;
    },
  });
  useEffect(() => {
    if (!register || fileId) return;
    const stored = parseVaultIdList(search.folder);
    if (!stored.length) return;
    const canonical = canonicalVaultPath(register.folders, stored);
    if (canonical.join(",") === stored.join(",")) return;
    onSearch(withVaultLibraryFields(search, { path: canonical }));
  }, [register, search, onSearch, fileId]);
  function openFolder(id: string | null) {
    const nextPath = folderPathIds(register?.folders ?? [], id);
    onSearch(
      withVaultLibraryFields(search, {
        path: nextPath,
        expanded: expandedForPath(nextPath, parseVaultIdList(search.expand)),
        fileId: null,
      }),
    );
  }
  function openFile(id: string, kind: "preview" | "detail") {
    onSearch(withVaultLibraryFields(search, { fileId: id, view: kind === "preview" ? "preview" : null }), "push");
  }
  function leaveFile() {
    if (typeof window !== "undefined" && vaultBackAction(window.history.state) === "history") {
      window.history.back();
      return;
    }
    const fromList = path.length ? path : folderPathIds(register?.folders ?? [], openRow?.folderId ?? null);
    onSearch(
      withVaultLibraryFields(search, {
        path: fromList,
        expanded: expandedForPath(fromList, parseVaultIdList(search.expand)),
        fileId: null,
      }),
    );
  }
  const run = async (work: () => Promise<unknown>) => {
    try {
      const result = await work();
      if (result && typeof result === "object" && "error" in result) throw new Error("Not found");
      setNote(null);
      await refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not do that.");
    }
  };
  return (
    <div
      data-help="drawing-register"
      className={cn("flex flex-col gap-3", fileId ? "min-w-0" : "min-h-0 flex-1 overflow-hidden")}
    >
      <div className="flex shrink-0 flex-wrap items-end gap-2">
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Find
          <Input className="h-8 w-40 py-0 text-xs" value={q} onChange={(event) => onQuery(event.target.value)} />
        </label>
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Job
          <Select className="h-8 w-auto max-w-40 py-0 text-xs" value={fieldJobId} onChange={(event) => onJob(event.target.value)}>
            <option value="">All</option>
            {(register?.jobs ?? []).map((job) => (
              <option key={job.id} value={job.id}>
                {job.number}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Status
          <Select
            className="h-8 w-auto max-w-36 py-0 text-xs"
            value={status}
            onChange={(event) => onStatus(event.target.value as (typeof STATUSES)[number])}
          >
            <option value="">All</option>
            <option value="draft">Draft</option>
            <option value="review">Review</option>
            <option value="approved">Approved</option>
            <option value="issued">Issued</option>
            <option value="superseded">Superseded</option>
          </Select>
        </label>
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Checkout
          <Select
            className="h-8 w-auto py-0 text-xs"
            value={checkout}
            data-help="vault-checkout"
            data-testid="vault-checkout-filter"
            onChange={(event) => onCheckout(event.target.value as "any" | "out" | "mine")}
          >
            <option value="any">Any</option>
            <option value="out">Checked out</option>
            <option value="mine">Checked out by me</option>
          </Select>
        </label>
        {register?.canChange ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => setAdding(folderId)}>
            Add file
          </Button>
        ) : null}
      </div>
      {note ? <p className="shrink-0 text-sm text-danger">{note}</p> : null}
      {error ? <p className="shrink-0 text-sm text-danger">Could not load files.</p> : null}
      {loading && !fileId ? <p className="shrink-0 text-sm text-muted">Loading…</p> : null}
      {fileId && previewing && previewQuery.data ? (
        <DrawingPreview
          key={`${previewQuery.data.drawingId}:${previewQuery.data.revisionId}:${previewQuery.data.filename}`}
          preview={previewQuery.data}
          onBack={leaveFile}
        />
      ) : fileId && previewing && openRow?.revisionId && previewQuery.isPending ? (
        <FileBack onBack={leaveFile} label="Loading…" />
      ) : fileId && previewing && previewQuery.isError ? (
        <FileBack
          onBack={leaveFile}
          bad
          label={previewQuery.error instanceof Error ? previewQuery.error.message : "Preview is not available."}
        />
      ) : fileId && register ? (
        <DrawingDetail register={register} drawingId={fileId} onBack={leaveFile} />
      ) : fileId ? (
        <FileBack onBack={leaveFile} label={loading ? "Loading…" : "Not found"} />
      ) : register ? (
        <VaultFiles
          register={register}
          filtering={Boolean(q || fieldJobId || status || checkout !== "any")}
          folderId={folderId}
          expandedIds={expandedIds}
          onOpenFolder={openFolder}
          onExpandedIds={(ids) => onSearch(withVaultLibraryFields(search, { expanded: ids }))}
          onOpenFile={openFile}
          scrollMemory={{
            path: vaultFolderPath({
              pathname: "/engineering",
              tab: search.tab,
              checkout: search.checkout,
              folder: search.folder,
            }),
            locationKey,
            ready: true,
          }}
          onCheckout={(id) =>
            void run(async () => {
              const locked = await checkoutDrawingFile({ data: { drawingId: id } });
              if (locked && typeof locked === "object" && "error" in locked) return locked;
              const drawing = register.drawings.find((row) => row.id === id);
              if (!drawing?.revisionId) throw new Error(PREVIEW_MESSAGE.missing_file);
              await saveVaultDownload(drawing.id, drawing.revisionId, false);
              return locked;
            })
          }
          onCheckIn={setCheckInId}
          onForceUnlock={setUnlockId}
          onDelete={setDropId}
          onRename={setEditRow}
          onMove={setMoveRow}
          onUpload={(id, files) => {
            setDropFiles(files?.length ? files : null);
            setAdding(id);
          }}
          onNote={setNote}
          onChanged={() => void refresh()}
          onClearQuery={() => onQuery("")}
          onCompare={onCompare}
        />
      ) : null}
      {adding !== false && register ? (
        <DrawingAdd
          folderId={adding}
          folders={register.folders}
          drawings={register.drawings}
          initialFiles={dropFiles}
          onClose={() => {
            setAdding(false);
            setDropFiles(null);
          }}
        />
      ) : null}
      {checkInId ? (
        <CheckInDialog
          drawingId={checkInId}
          drawingNumber={register?.drawings.find((row) => row.id === checkInId)?.drawingNumber ?? ""}
          revisionLabel={register?.drawings.find((row) => row.id === checkInId)?.revisionLabel ?? ""}
          currentFilename={register?.drawings.find((row) => row.id === checkInId)?.filename ?? ""}
          knownNumbers={register?.drawings.map((row) => row.drawingNumber) ?? []}
          onClose={() => setCheckInId(null)}
          onDone={async () => {
            await refresh();
          }}
        />
      ) : null}
      {unlockId ? <UnlockDialog drawingId={unlockId} onClose={() => setUnlockId(null)} onDone={async () => { await refresh(); }} /> : null}
      {editRow ? (
        <EditDrawingDialog
          row={editRow}
          onClose={() => setEditRow(null)}
          onSaved={async () => {
            setEditRow(null);
            await refresh();
          }}
        />
      ) : null}
      {moveRow && register ? (
        <MoveFolderDialog
          row={moveRow}
          folders={register.folders}
          onClose={() => setMoveRow(null)}
          onSaved={async () => {
            setMoveRow(null);
            await refresh();
          }}
        />
      ) : null}
      {stateRow ? <MoveStateDialog row={stateRow} onClose={() => setStateRow(null)} onSaved={async () => { setStateRow(null); await refresh(); }} /> : null}
      {dropId ? (
        <Dialog title="Delete file" onClose={() => setDropId(null)}>
          <StepUpButton
            label="Delete"
            danger
            action="drawing.delete"
            scope={dropId}
            idPrefix="tree-drawing-delete"
            onGranted={(grantId) => {
              const id = dropId;
              void run(async () => {
                await deleteDrawingRecord({ data: { drawingId: id, grantId } });
                setDropId(null);
              });
            }}
          />
        </Dialog>
      ) : null}
      {folderAct ? (
        <FolderActDialog
          act={folderAct}
          folders={register?.folders ?? []}
          onClose={() => setFolderAct(null)}
          onSaved={async () => {
            setFolderAct(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function FileBack({ onBack, label, bad = false }: { onBack: () => void; label: string; bad?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <Button type="button" size="sm" variant="ghost" onClick={onBack}>
        Back
      </Button>
      <p className={bad ? "text-sm text-danger" : "text-sm text-muted"}>{label}</p>
    </div>
  );
}

function LockBadge({ row, actorUserId }: { row: Pick<DrawingListItem, "checkedOutBy" | "checkedOutByName" | "checkoutExpiresAt">; actorUserId: string }) {
  if (!drawingLockOpen(row.checkedOutBy, row.checkoutExpiresAt)) return <span className="w-fit text-xs text-muted">In</span>;
  const mine = row.checkedOutBy === actorUserId;
  const who = shopPersonLabel(row.checkedOutByName) ?? UNKNOWN_USER;
  return (
    <span data-testid="lock-badge" className="inline-flex w-fit items-center gap-1 rounded-sm border border-border px-2 py-0.5 text-xs">
      Out · {mine ? "you" : who} · {row.checkoutExpiresAt ? <DropWhen iso={row.checkoutExpiresAt} /> : "no expiry"}
    </span>
  );
}

function DropWhen({ iso }: { iso: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  if (!ready) return <>—</>;
  return <>{formatDropExpiry(new Date(iso)) || "—"}</>;
}

function DrawingDetail({
  register,
  drawingId,
  onBack,
}: {
  register: DrawingRegister;
  drawingId: string;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState<string | null>(null);
  const [checkIn, setCheckIn] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [unlock, setUnlock] = useState(false);
  const [plotId, setPlotId] = useState<string | null>(null);
  const [removed, setRemoved] = useState(false);
  const history = useQuery({
    queryKey: ["drawing-history", drawingId],
    queryFn: () => getDrawingHistory({ data: { drawingId } }),
  });
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["drawing-register"] });
    await qc.invalidateQueries({ queryKey: ["drawing-history", drawingId] });
  };
  const run = useMutation({
    mutationFn: async (kind: "checkout" | "cancel") => {
      const result =
        kind === "checkout"
          ? await checkoutDrawingFile({ data: { drawingId } })
          : await cancelDrawingCheckout({ data: { drawingId } });
      if (isEngineeringNotFound(result)) throw new Error("Not found");
      if (kind === "checkout") {
        const listed = register.drawings.find((item) => item.id === drawingId);
        const opened = asHistory(history.data);
        const revisionId = listed?.revisionId ?? opened?.revisions.at(-1)?.id;
        if (!revisionId) throw new Error(PREVIEW_MESSAGE.missing_file);
        await saveVaultDownload(drawingId, revisionId, false);
      }
    },
    onSuccess: () => {
      setNote(null);
      setUndoOpen(false);
      void refresh();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not do that."),
  });
  const drop = useMutation({
    mutationFn: async (input: { kind: "delete" | "restore"; grantId: string }) => {
      const result =
        input.kind === "delete"
          ? await deleteDrawingRecord({ data: { drawingId, grantId: input.grantId } })
          : await restoreDrawingRecord({ data: { drawingId, grantId: input.grantId } });
      if (result && typeof result === "object" && "error" in result) throw new Error("Not found");
    },
    onSuccess: async (_value, input) => {
      setRemoved(input.kind === "delete");
      setNote(null);
      await refresh();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not do that."),
  });
  const detail = asHistory(history.data);
  if (history.data && !detail && !history.isLoading) {
    return (
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <p className="text-sm text-muted">Not found</p>
      </div>
    );
  }
  const row = register.drawings.find((item) => item.id === drawingId) ?? null;
  const checkedOutBy = detail?.checkedOutBy ?? row?.checkedOutBy ?? null;
  const expiresAt = detail?.checkoutExpiresAt ?? row?.checkoutExpiresAt ?? null;
  const lockOpen = drawingLockOpen(checkedOutBy, expiresAt);
  const headerControls = drawingDeskControls({
    canChange: register.canChange,
    canIssue: register.canIssue,
    actorUserId: register.actorUserId,
    revisionStatus: null,
    revisionAuthor: null,
    checkedOutBy,
    lockOpen,
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <h2 className="text-sm font-medium">
          {detail?.jobNumber ?? ""} {detail?.drawingNumber || "File"} {detail?.title ? `· ${detail.title}` : ""}
        </h2>
        <LockBadge
          row={{
            checkedOutBy,
            checkedOutByName: detail?.checkedOutByName ?? row?.checkedOutByName,
            checkoutExpiresAt: expiresAt,
          }}
          actorUserId={register.actorUserId}
        />
        {headerControls.checkout ? (
          <Button type="button" size="sm" onClick={() => run.mutate("checkout")} disabled={run.isPending}>
            Check out
          </Button>
        ) : null}
        {headerControls.cancelCheckout ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="undo-checkout"
            onClick={() => {
              if (checkedOutBy === register.actorUserId) run.mutate("cancel");
              else setUndoOpen(true);
            }}
            disabled={run.isPending}
          >
            Undo checkout
          </Button>
        ) : null}
        {headerControls.checkIn ? (
          <Button type="button" size="sm" onClick={() => setCheckIn(true)}>
            Check in
          </Button>
        ) : null}
        {headerControls.forceUnlock ? (
          <Button type="button" size="sm" variant="danger" onClick={() => setUnlock(true)}>
            Force unlock
          </Button>
        ) : null}
        {register.canSettings && !removed ? (
          <StepUpButton
            label="Delete"
            danger
            busy={drop.isPending}
            action="drawing.delete"
            scope={drawingId}
            idPrefix="drawing-delete"
            onGranted={(grantId) => drop.mutate({ kind: "delete", grantId })}
          />
        ) : null}
        {register.canSettings && removed ? (
          <StepUpButton
            label="Restore"
            busy={drop.isPending}
            action="drawing.restore"
            scope={drawingId}
            idPrefix="drawing-restore"
            onGranted={(grantId) => drop.mutate({ kind: "restore", grantId })}
          />
        ) : null}
      </div>
      {note ? <p className="text-sm text-danger">{note}</p> : null}
      {history.isLoading ? <p className="text-sm text-muted">Loading…</p> : null}
      {detail ? (
        <ul className="flex flex-col gap-2">
          {detail.revisions.map((rev) => {
            const controls = drawingDeskControls({
              canChange: register.canChange,
              canIssue: register.canIssue,
              actorUserId: register.actorUserId,
              revisionStatus: rev.revisionStatus,
              revisionAuthor: rev.createdBy,
              checkedOutBy,
              lockOpen,
            });
            return (
              <li key={rev.id} className="flex flex-col gap-1 rounded-sm border border-border px-2 py-1.5">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{rev.filename}</span>
                  <span className="text-xs uppercase text-muted">{rev.revisionStatus}</span>
                  <span className="text-xs text-muted">{rev.createdByName || UNKNOWN_USER}</span>
                  <DeviceStamp iso={rev.createdAt} />
                </div>
                {rev.comment ? <p className="text-xs text-muted">{rev.comment}</p> : null}
                <div className="flex flex-wrap gap-1">
                  <Button type="button" size="sm" variant="secondary" onClick={() => void saveDownload(drawingId, rev.id, false, setNote)}>
                    Download
                  </Button>
                  {rev.plot ? (
                    <Button type="button" size="sm" variant="secondary" onClick={() => setPlotId(plotId === rev.id ? null : rev.id)}>
                      Plot
                    </Button>
                  ) : null}
                  {controls.submit ? (
                    <StatusButton label="Submit" revisionId={rev.id} kind="submit" onDone={refresh} onError={setNote} />
                  ) : null}
                  {controls.approve ? (
                    <StatusButton label="Approve" revisionId={rev.id} kind="approve" onDone={refresh} onError={setNote} />
                  ) : null}
                  {controls.issue ? (
                    <StatusButton label="Issue" revisionId={rev.id} kind="issue" onDone={refresh} onError={setNote} />
                  ) : null}
                </div>
                {plotId === rev.id ? <PlotFrame drawingId={drawingId} revisionId={rev.id} /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {detail && detail.events.length ? (
        <ul data-testid="drawing-events" className="flex w-fit flex-col gap-1">
          {detail.events.map((event) => (
            <li key={event.id} className="flex w-fit flex-wrap items-baseline gap-2 text-xs">
              <span>{event.action}</span>
              <span className="text-muted">{event.actorName || UNKNOWN_USER}</span>
              {event.detail ? <span className="text-muted">{event.detail}</span> : null}
              <DeviceStamp iso={event.createdAt} />
            </li>
          ))}
        </ul>
      ) : null}
      {checkIn ? (
        <CheckInDialog
          drawingId={drawingId}
          drawingNumber={detail?.drawingNumber || row?.drawingNumber || ""}
          revisionLabel={row?.revisionLabel ?? ""}
          currentFilename={row?.filename || detail?.revisions.at(-1)?.filename || ""}
          knownNumbers={register.drawings.map((item) => item.drawingNumber)}
          onClose={() => setCheckIn(false)}
          onDone={refresh}
        />
      ) : null}
      {undoOpen ? (
        <UndoCheckoutConfirm
          fileName={detail?.drawingNumber || row?.drawingNumber || row?.title || "this file"}
          holderName={shopPersonLabel(detail?.checkedOutByName ?? row?.checkedOutByName) ?? UNKNOWN_USER}
          pending={run.isPending}
          onCancel={() => setUndoOpen(false)}
          onConfirm={() => run.mutate("cancel")}
        />
      ) : null}
      {unlock ? <UnlockDialog drawingId={drawingId} onClose={() => setUnlock(false)} onDone={refresh} /> : null}
    </div>
  );
}

function StatusButton({
  label,
  revisionId,
  kind,
  onDone,
  onError,
}: {
  label: string;
  revisionId: string;
  kind: "submit" | "approve" | "issue";
  onDone: () => Promise<void>;
  onError: (note: string) => void;
}) {
  const run = useMutation({
    mutationFn: async () => {
      const result =
        kind === "submit"
          ? await submitDrawingForReview({ data: { revisionId } })
          : kind === "approve"
            ? await approveDrawingRevision({ data: { revisionId } })
            : await issueDrawingRevision({ data: { revisionId } });
      if (isEngineeringNotFound(result)) throw new Error("Not found");
    },
    onSuccess: () => {
      onError("");
      void onDone();
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not do that."),
  });
  return (
    <Button type="button" size="sm" onClick={() => run.mutate()} disabled={run.isPending}>
      {label}
    </Button>
  );
}

function PlotFrame({ drawingId, revisionId }: { drawingId: string; revisionId: string }) {
  const file = useQuery({
    queryKey: ["drawing-plot", drawingId, revisionId],
    queryFn: () => downloadDrawingFile({ data: { drawingId, revisionId, plot: true } }),
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.data || !("base64" in file.data)) return;
    const bytes = Uint8Array.from(atob(file.data.base64), (ch) => ch.charCodeAt(0));
    const next = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file.data]);
  if (file.isError) return <p className="text-xs text-danger">Could not load the plot.</p>;
  if (!url) return <p className="text-xs text-muted">Loading plot…</p>;
  return <iframe title="Plot preview" src={url} className="h-48 w-full max-w-xl border border-border" />;
}

async function saveDownload(drawingId: string, revisionId: string, plot: boolean, onError: (note: string) => void) {
  try {
    await saveVaultDownload(drawingId, revisionId, plot);
    onError("");
  } catch (err) {
    onError(err instanceof Error ? err.message : "Could not download.");
  }
}

async function readUpload(file: File): Promise<{ filename: string; base64: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { filename: file.name, base64: btoa(binary) };
}

function CheckInDialog({
  drawingId,
  drawingNumber,
  revisionLabel,
  currentFilename,
  knownNumbers,
  onClose,
  onDone,
}: {
  drawingId: string;
  drawingNumber: string;
  revisionLabel: string;
  currentFilename: string;
  knownNumbers: string[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [dwg, setDwg] = useState<File | null>(null);
  const [plot, setPlot] = useState<File | null>(null);
  const [comment, setComment] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const kind = vaultKind(currentFilename);
  const typeError = dwg ? checkInTypeError(dwg.name, kind, drawingNumber, currentFilename) : null;
  const foreign = dwg && !typeError ? foreignDrawingNumber(dwg.name, drawingNumber, knownNumbers) : null;
  const save = useMutation({
    mutationFn: async () => {
      if (!dwg) throw new Error("Choose a file.");
      const refused = checkInTypeError(dwg.name, kind, drawingNumber, currentFilename);
      if (refused) throw new Error(refused);
      const file = await readUpload(dwg);
      const result = await checkInDrawingFile({
        data: {
          drawingId,
          file,
          comment,
          plot: plot ? await readUpload(plot) : undefined,
        },
      });
      if (isEngineeringNotFound(result)) throw new Error("Not found");
    },
    onSuccess: async () => {
      await onDone();
      onClose();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not check in."),
  });
  const alert = typeError || note;
  return (
    <Dialog title="Check in" onClose={onClose}>
      <p className="text-sm">
        {drawingNumber || "This file"}
        {revisionLabel ? ` Rev ${revisionLabel}` : ""}
      </p>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        File
        <input
          className="w-fit text-sm"
          type="file"
          onChange={(event) => {
            setDwg(event.target.files?.[0] ?? null);
            setNote(null);
          }}
        />
      </label>
      {foreign && dwg ? (
        <p className="max-w-sm text-sm" data-testid="check-in-confirm">
          {checkInConfirm(dwg.name, drawingNumber, revisionLabel)}
        </p>
      ) : null}
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Comment
        <Input className="w-64" value={comment} onChange={(event) => setComment(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        PDF plot
        <input className="w-fit text-sm" type="file" accept=".pdf" onChange={(event) => setPlot(event.target.files?.[0] ?? null)} />
      </label>
      {alert ? (
        <p role="alert" className="max-w-sm text-sm text-danger" data-testid="check-in-error">
          {alert}
        </p>
      ) : null}
      <Button type="button" disabled={!dwg || Boolean(typeError) || comment.trim() === "" || save.isPending} onClick={() => save.mutate()}>
        Check in
      </Button>
    </Dialog>
  );
}

function UnlockDialog({ drawingId, onClose, onDone }: { drawingId: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [grantId, setGrantId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const result = await forceUnlockDrawingFile({ data: { drawingId, grantId: grantId ?? "" } });
      if (isEngineeringNotFound(result)) throw new Error("Not found");
    },
    onSuccess: async () => {
      await onDone();
      onClose();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not unlock."),
  });
  return (
    <Dialog title="Force unlock" onClose={onClose}>
      <MajorStepUp action="drawing.force-unlock" scope={drawingId} idPrefix="drawing-unlock" onGrant={setGrantId} />
      {note ? <p className="text-xs text-danger">{note}</p> : null}
      <Button type="button" variant="danger" disabled={grantId == null || save.isPending} onClick={() => save.mutate()}>
        Force unlock
      </Button>
    </Dialog>
  );
}

function EditDrawingDialog({
  row,
  onClose,
  onSaved,
}: {
  row: DrawingListItem;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [number, setNumber] = useState(row.drawingNumber);
  const [title, setTitle] = useState(row.title);
  const [discipline, setDiscipline] = useState(row.discipline);
  const [note, setNote] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => saveDrawingFieldsFile({ data: { drawingId: row.id, drawingNumber: number, title, discipline } }),
    onSuccess: async (result) => {
      if (result && typeof result === "object" && "error" in result) {
        setNote("Not found");
        return;
      }
      await onSaved();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not save."),
  });
  return (
    <Dialog title="Edit file" onClose={onClose}>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Number
        <Input className="w-32" value={number} onChange={(event) => setNumber(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Title
        <Input className="w-56" value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Discipline
        <Input className="w-40" value={discipline} onChange={(event) => setDiscipline(event.target.value)} />
      </label>
      {note ? <p className="text-xs text-danger">{note}</p> : null}
      <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
        Save
      </Button>
    </Dialog>
  );
}

function MoveFolderDialog({
  row,
  folders,
  onClose,
  onSaved,
}: {
  row: DrawingListItem;
  folders: DrawingRegister["folders"];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [folderId, setFolderId] = useState(row.folderId ?? "");
  const [note, setNote] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => saveDrawingFieldsFile({ data: { drawingId: row.id, folderId: folderId || null } }),
    onSuccess: async (result) => {
      if (result && typeof result === "object" && "error" in result) {
        setNote("Not found");
        return;
      }
      await onSaved();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not move."),
  });
  return (
    <Dialog title="Move to folder" onClose={onClose}>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Folder
        <Select className="w-auto max-w-56" value={folderId} onChange={(event) => setFolderId(event.target.value)}>
          <option value="">Vault root</option>
          {folders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </Select>
      </label>
      {note ? <p className="text-xs text-danger">{note}</p> : null}
      <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
        Move
      </Button>
    </Dialog>
  );
}

function MoveStateDialog({
  row,
  onClose,
  onSaved,
}: {
  row: DrawingListItem;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const structure = useQuery({ queryKey: ["vault-structure"], queryFn: () => readVaultStructureFile() });
  const states = structure.data && typeof structure.data === "object" && "states" in structure.data ? structure.data.states : [];
  const [stateId, setStateId] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (grantId: string) => changeVaultStructure({ data: { op: "moveDrawing", drawingId: row.id, stateId, grantId } }),
    onSuccess: async (result) => {
      if (result && typeof result === "object" && "error" in result) {
        setNote("Not found");
        return;
      }
      await onSaved();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not move."),
  });
  return (
    <Dialog title="Move state" onClose={onClose}>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        State
        <Select className="w-auto max-w-40" value={stateId} onChange={(event) => setStateId(event.target.value)}>
          <option value="">Choose</option>
          {states.map((state) => (
            <option key={state.id} value={state.id}>
              {state.name}
            </option>
          ))}
        </Select>
      </label>
      {note ? <p className="text-xs text-danger">{note}</p> : null}
      <StepUpButton
        label="Move to state"
        ready={Boolean(stateId)}
        busy={save.isPending}
        action="drawing.structure"
        scope={row.id}
        idPrefix="desk-move-state"
        onGranted={(grantId) => save.mutate(grantId)}
      />
    </Dialog>
  );
}

function FolderActDialog({
  act,
  folders,
  onClose,
  onSaved,
}: {
  act: { id: string; name: string; kind: "rename" | "move" | "remove" };
  folders: DrawingRegister["folders"];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(act.name);
  const [parentId, setParentId] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const ready = act.kind === "remove" || (act.kind === "rename" ? name.trim() !== "" && name.trim() !== act.name : true);
  const save = async (grantId: string) => {
    try {
      const result =
        act.kind === "rename"
          ? await changeVaultStructure({ data: { op: "renameFolder", folderId: act.id, name, grantId } })
          : act.kind === "move"
            ? await changeVaultStructure({ data: { op: "moveFolder", folderId: act.id, parentId: parentId || null, grantId } })
            : await changeVaultStructure({ data: { op: "removeFolder", folderId: act.id, grantId } });
      if (result && typeof result === "object" && "error" in result) throw new Error("Not found");
      await onSaved();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not save.");
    }
  };
  return (
    <Dialog title={act.kind === "rename" ? "Rename folder" : act.kind === "move" ? "Move folder" : "Remove folder"} onClose={onClose}>
      {act.kind === "rename" ? (
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Name
          <Input className="w-48" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}
      {act.kind === "move" ? (
        <label className="flex w-fit flex-col gap-1 text-xs text-muted">
          Under
          <Select className="w-auto max-w-56" value={parentId} onChange={(event) => setParentId(event.target.value)}>
            <option value="">Vault root</option>
            {folders.filter((folder) => folder.id !== act.id).map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {note ? <p className="text-xs text-danger">{note}</p> : null}
      <StepUpButton
        label={act.kind === "remove" ? "Remove folder" : "Save"}
        danger={act.kind === "remove"}
        ready={ready}
        action="drawing.structure"
        scope={`folder:${act.id}`}
        idPrefix={`tree-folder-${act.kind}`}
        onGranted={(grantId) => void save(grantId)}
      />
    </Dialog>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex w-fit max-w-lg flex-col gap-3 rounded-sm border border-border bg-surface p-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium">{title}</h2>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
        {children}
      </div>
    </PaneModal>
  );
}

function KeepForm({
  shopId,
  initial,
}: {
  shopId: string;
  initial: {
    checkoutExpirySeconds: number | null;
    maxBytes: number;
    retentionMode: "keep_all" | "draft_prune" | "keep_last_n" | "years_after_close";
    draftPruneDays: number;
    keepLastN: number;
    yearsAfterClose: number;
    blockedExtensions: string[];
    markupEnabled: boolean;
  };
}) {
  const qc = useQueryClient();
  const [markup, setMarkup] = useState(initial.markupEnabled);
  const initialBlocked = initial.blockedExtensions.join(", ");
  const [blocked, setBlocked] = useState(initialBlocked);
  const [expiry, setExpiry] = useState(expiryKey(initial.checkoutExpirySeconds));
  const [maxMb, setMaxMb] = useState(String(Math.round(initial.maxBytes / (1024 * 1024))));
  const [mode, setMode] = useState(initial.retentionMode);
  const [draftDays, setDraftDays] = useState(String(initial.draftPruneDays));
  const [keepLast, setKeepLast] = useState(String(initial.keepLastN));
  const [years, setYears] = useState(String(initial.yearsAfterClose));
  const [grantId, setGrantId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty =
    expiry !== expiryKey(initial.checkoutExpirySeconds) ||
    maxMb !== String(Math.round(initial.maxBytes / (1024 * 1024))) ||
    mode !== initial.retentionMode ||
    draftDays !== String(initial.draftPruneDays) ||
    keepLast !== String(initial.keepLastN) ||
    years !== String(initial.yearsAfterClose) ||
    normalizeBlockedExtensions(blocked).join(", ") !== initialBlocked ||
    markup !== initial.markupEnabled;
  const save = useMutation({
    mutationFn: () =>
      saveVaultSettingsFile({
        data: {
          grantId: grantId ?? "",
          checkoutExpirySeconds: EXPIRY.find((row) => row[0] === expiry)?.[2] ?? 604800,
          maxBytes: Math.min(2048, Math.max(1, Number(maxMb) || 100)) * 1024 * 1024,
          retentionMode: mode,
          draftPruneDays: Number(draftDays) || 90,
          keepLastN: Number(keepLast) || 3,
          yearsAfterClose: Number(years) || 7,
          blockedExtensions: normalizeBlockedExtensions(blocked),
          markupEnabled: markup,
        },
      }),
    onSuccess: async (result) => {
      if (isEngineeringNotFound(result)) {
        setError("Not found");
        return;
      }
      setError(null);
      await qc.invalidateQueries({ queryKey: ["vault-settings"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save."),
  });
  return (
    <div className="flex max-w-md flex-col gap-6">
    <form
      className="flex max-w-md flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Check-out expiry
        <Select className="w-auto max-w-40" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
          {EXPIRY.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Max file size (MB)
        <Input className="w-24" inputMode="numeric" value={maxMb} onChange={(event) => setMaxMb(event.target.value)} />
      </label>
      <label className="flex w-fit flex-col gap-1 text-xs text-muted">
        Retention
        <Select className="w-auto max-w-56" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
          <option value="keep_all">Keep all</option>
          <option value="draft_prune">Prune drafts</option>
          <option value="keep_last_n">Keep last N</option>
          <option value="years_after_close">Years after close</option>
        </Select>
      </label>
      {mode === "draft_prune" ? (
        <Field label="Draft days" value={draftDays} onChange={setDraftDays} />
      ) : null}
      {mode === "keep_last_n" ? <Field label="Keep last" value={keepLast} onChange={setKeepLast} /> : null}
      {mode === "years_after_close" ? <Field label="Years" value={years} onChange={setYears} /> : null}
      <div className="flex w-fit max-w-full flex-col gap-1 text-xs text-muted" data-testid="vault-blocked-extensions">
        <label htmlFor="vault-blocked-input">Blocked file types</label>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Input
            id="vault-blocked-input"
            className="w-80 max-w-full"
            value={blocked}
            spellCheck={false}
            placeholder="None. Every type is allowed."
            onChange={(event) => setBlocked(event.target.value)}
          />
          <Button type="button" size="sm" variant="ghost" onClick={() => setBlocked(DEFAULT_BLOCKED_EXTENSIONS.join(", "))}>
            Default list
          </Button>
        </div>
        <span>Extensions, separated by commas. Every file is still size-checked, scanned, and must match its extension.</span>
      </div>
      <div className="flex w-fit max-w-md flex-col gap-1 text-xs text-muted" data-testid="vault-markup-setting">
        <label className="flex h-11 w-fit items-center gap-2 text-sm" htmlFor="vault-markup-input">
          <input
            id="vault-markup-input"
            type="checkbox"
            checked={markup}
            onChange={(event) => setMarkup(event.target.checked)}
          />
          Drawing markup: {markup ? "On" : "Off"}
        </label>
        <span>
          Lets people mark up a drawing and send the marks to the CAD group as a change request. The drawing file is never changed by a mark. Off until you turn it on.
        </span>
      </div>
      <MajorStepUp action="drawing.settings" scope={vaultShopScope(shopId)} idPrefix="vault-settings" onGrant={setGrantId} />
      <StickySaveBar
        home="local"
        dirty={dirty}
        pending={save.isPending}
        valid={grantId != null}
        error={error}
        onSave={() => save.mutate()}
        onDiscard={() => {
          setExpiry(expiryKey(initial.checkoutExpirySeconds));
          setMaxMb(String(Math.round(initial.maxBytes / (1024 * 1024))));
          setMode(initial.retentionMode);
          setDraftDays(String(initial.draftPruneDays));
          setKeepLast(String(initial.keepLastN));
          setYears(String(initial.yearsAfterClose));
          setBlocked(initialBlocked);
          setMarkup(initial.markupEnabled);
        }}
      />
    </form>
    <LoadtestCleanup />
    </div>
  );
}

function LoadtestCleanup() {
  const client = useQueryClient();
  const [note, setNote] = useState<string | null>(null);
  const clearLoad = useMutation({
    mutationFn: (grantId: string) => clearLoadtestDrawings({ data: { grantId } }),
    onSuccess: (result) => {
      if (isEngineeringNotFound(result)) {
        setNote("Not found");
        return;
      }
      if (result && "ok" in result && result.ok) setNote(`Removed ${result.drawings} load-test files.`);
      else if (result && "message" in result) setNote(result.message);
      void client.invalidateQueries({ queryKey: ["drawing-register"] });
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not remove load-test files."),
  });
  return (
    <div className="flex w-fit max-w-md flex-col gap-1 text-xs text-muted" data-testid="vault-loadtest-cleanup">
      <p className="text-sm font-medium text-fg">Load-test files</p>
      <span>Removes drawings tagged as load tests. Step-up opens only when you click the button.</span>
      <StepUpButton
        label="Remove load test"
        danger
        action="drawing.loadtest-cleanup"
        scope="loadtest"
        idPrefix="loadtest-cleanup"
        busy={clearLoad.isPending}
        onGranted={(grantId) => clearLoad.mutate(grantId)}
      />
      {note ? <p className="text-xs text-muted">{note}</p> : null}
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex w-fit flex-col gap-1 text-xs text-muted">
      {label}
      <Input className="w-24" inputMode="numeric" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function HoldsForm({ shopId }: { shopId: string }) {
  const [q, setQ] = useState("");
  const [drawingId, setDrawingId] = useState<number | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [picked, setPicked] = useState("");
  const [on, setOn] = useState(true);
  const [grantId, setGrantId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const targets = useQuery({
    queryKey: ["vault-hold-targets", q],
    queryFn: () => searchVaultHoldTargets({ data: { q } }),
    enabled: q.trim() !== "",
  });
  const found = q.trim() !== "" && targets.data && typeof targets.data === "object" && "drawings" in targets.data ? targets.data : null;
  const save = useMutation({
    mutationFn: () =>
      setVaultHoldFile({
        data: {
          grantId: grantId ?? "",
          drawingId,
          fieldJobId: jobId,
          on,
        },
      }),
    onSuccess: (result) => setNote(isEngineeringNotFound(result) ? "Not found" : "Saved"),
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not save."),
  });
  return (
    <form
      className="flex w-fit max-w-md flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Label className="flex w-fit flex-col gap-1 text-xs">
        Find a file or job
        <Input className="w-56" value={q} onChange={(event) => setQ(event.target.value)} />
      </Label>
      {picked ? <p className="w-fit text-sm">{picked}</p> : null}
      {found ? (
        <ul className="flex w-fit flex-col gap-1">
          {found.drawings.map((row) => (
            <li key={`d-${row.id}`}>
              <button
                type="button"
                className="w-fit text-left text-sm"
                onClick={() => {
                  setDrawingId(Number(row.id));
                  setJobId(null);
                  setPicked([row.drawingNumber, row.title].filter(Boolean).join(" · ") || "File");
                }}
              >
                {row.drawingNumber || "File"}
                {row.title ? ` · ${row.title}` : ""}
              </button>
            </li>
          ))}
          {found.jobs.map((row) => (
            <li key={`j-${row.id}`}>
              <button
                type="button"
                className="w-fit text-left text-sm"
                onClick={() => {
                  setJobId(row.id);
                  setDrawingId(null);
                  setPicked(`Job ${row.number}`);
                }}
              >
                Job {row.number}
                {row.name ? ` · ${row.name}` : ""}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="flex w-fit items-center gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(event) => setOn(event.target.checked)} />
        Legal hold
      </label>
      <MajorStepUp action="drawing.settings" scope={vaultShopScope(shopId)} idPrefix="vault-hold" onGrant={setGrantId} />
      <Button type="submit" disabled={grantId == null || save.isPending || (drawingId == null && jobId == null)}>
        Save hold
      </Button>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
    </form>
  );
}

function PurgeForm({ shopId }: { shopId: string }) {
  const [grantId, setGrantId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const preview = useMutation({
    mutationFn: () => previewDrawingPurge(),
    onSuccess: (result) => {
      if (isEngineeringNotFound(result)) {
        setNote("Not found");
        return;
      }
      setNote(`${result.items.length} to remove. ${result.blocked} blocked by a hold.`);
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not preview."),
  });
  const commit = useMutation({
    mutationFn: () => commitDrawingPurge({ data: { grantId: grantId ?? "" } }),
    onSuccess: (result) => setNote(result && "removed" in result ? `Removed ${result.removed}.` : "Not found"),
    onError: (err) => setNote(err instanceof Error ? err.message : "Purge did not run."),
  });
  return (
    <div className="flex max-w-md flex-col gap-3">
      <Button type="button" onClick={() => preview.mutate()}>
        Preview
      </Button>
      <p className="text-sm text-muted">{note ?? "Preview lists what purge would remove. A hold stays."}</p>
      <MajorStepUp action="drawing.purge" scope={vaultShopScope(shopId)} idPrefix="vault-purge" onGrant={setGrantId} />
      <Button type="button" disabled={grantId == null || commit.isPending} onClick={() => commit.mutate()}>
        Purge
      </Button>
    </div>
  );
}
