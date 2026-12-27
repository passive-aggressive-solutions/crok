import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type ToggleEvent } from "react";
import { BuilderDock, useBuilderDocks } from "@/components/estimate-builder-dock";
import { BuilderDeleteDialog, BuilderRenameDialog } from "@/components/estimate-builder-menu";
import { BuilderWalkthroughHelp } from "@/components/help-doc-link";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import {
  attributesFromSource,
  stackedPlacePoint,
  zoneTotals,
  type BuilderArea,
  type BuilderAttributes,
  type BuilderFlowLink,
  type BuilderItem,
  type BuilderLink,
  type BuilderMuscle,
  type BuilderMuscleLink,
  type BuilderShell,
  type BuilderSystem,
  type BuilderZone,
  type Capability,
} from "@/lib/estimate-builder-core";
import {
  copyBuilderFrame,
  createBuilderFrame,
  createBuilderShell,
  deleteBuilderFrame,
  linkBuilderFlow,
  linkBuilderMuscles,
  loadEstimateBuilder,
  loadEstimateLinesIntoBuilder,
  moveBuilderFrameAt,
  resizeBuilderFrameAt,
  placeBuilderItem,
  removeBuilderItemFromCanvas,
  saveBuilderToEstimate,
  unlinkBuilderFlow,
  unlinkBuilderItems,
  unlinkBuilderMuscleLink,
  updateBuilderArea,
  updateBuilderItem,
  updateBuilderLocalLabor,
  updateBuilderShell,
  updateBuilderSystem,
  updateBuilderZone,
} from "@/lib/estimate-builder";
import { contentCounts, deleteNeedsStep, deleteSummary, type CopyBoard } from "@/lib/estimate-builder-copy";
import { formatMoney } from "@/lib/money";
import {
  BUILDER_WORKING_COPY_NOTE,
  DROP_ON_SHELL_MESSAGE,
  isSimpleBoard,
  partPlacePlan,
  simpleViewFrames,
  zoneForNewShell,
  formatBuilderAmps,
  formatBuilderHours,
  formatBuilderQty,
  layoutBoardFrames,
  rollUpMuscleEntries,
  shellTileFacts,
} from "@/lib/estimate-builder-shell";
import { ShellPopout } from "@/components/estimate-builder-shell-popout";
import { listParts } from "@/lib/parts";
import type { CatalogPart } from "@/lib/types";

const BuilderCanvas = lazy(() =>
  import("@/components/estimate-builder-canvas").then((mod) => ({ default: mod.EstimateBuilderCanvas })),
);

type Board = {
  projectId?: number;
  canEdit: boolean;
  canLoadLines?: boolean;
  lineOrder?: { lineId: number; builderItemId: number | null; sectionId: number | null; sortOrder: number }[];
  items: BuilderItem[];
  links: BuilderLink[];
  areas: BuilderArea[];
  systems: BuilderSystem[];
  zones: BuilderZone[];
  shells: BuilderShell[];
  muscles: BuilderMuscle[];
  flowLinks: BuilderFlowLink[];
  muscleLinks: BuilderMuscleLink[];
  hint?: string;
  written?: number;
};

type LoadCounts = {
  loaded: number;
  skippedPurchased: number;
  alreadyInBuilder: number;
  builtShells?: boolean;
};

type Kind = "all" | "part" | "assembly";
type PhonePane = "library" | "canvas" | "item" | "zones";
type SideTab = "item" | "flow" | "zones";

const EMPTY: BuilderAttributes = {
  belongsTo: "",
  powerZone: "",
  loadAmps: 99,
  loadType: "AC",
  qty: 1,
  receives: ["", "", "", "", ""],
  sends: ["", "", "", "", ""],
  capabilities: [],
};

function sameAttrs(a: BuilderAttributes, b: BuilderAttributes): boolean {
  return JSON.stringify(attributesFromSource(a)) === JSON.stringify(attributesFromSource(b));
}

function attrsOf(item: BuilderItem): BuilderAttributes {
  return {
    belongsTo: item.belongsTo,
    powerZone: item.powerZone,
    loadAmps: item.loadAmps,
    loadType: item.loadType,
    qty: item.qty,
    receives: [...item.receives],
    sends: [...item.sends],
    capabilities: item.capabilities.map((row) => ({ key: row.key, value: row.value })),
  };
}

function problem(err: unknown): string {
  return err instanceof Error ? err.message : "Couldn't save";
}

function dialogSpot(): { x: number; y: number } {
  if (typeof window === "undefined") return { x: 24, y: 80 };
  return { x: Math.max(16, window.innerWidth - 360), y: 96 };
}

function copyBoard(board: Board): CopyBoard {
  return {
    areas: board.areas,
    systems: board.systems,
    zones: board.zones,
    shells: board.shells,
    items: board.items.map((item) => ({
      id: item.id,
      shellId: item.shellId,
      partId: item.partId,
      sourceKind: item.sourceKind,
      partNumber: item.partNumber,
      name: item.name,
      x: item.x,
      y: item.y,
      unit: item.unit,
      unitCost: item.unitCost,
      qty: item.qty,
      belongsTo: item.belongsTo,
      powerZone: item.powerZone,
      loadAmps: item.loadAmps,
      loadType: item.loadType,
      receives: item.receives,
      sends: item.sends,
      capabilities: item.capabilities,
    })),
    links: board.links,
    muscles: board.muscles.map((muscle) => ({
      id: muscle.id,
      shellId: muscle.shellId,
      laborKey: muscle.laborKey,
      label: muscle.label,
      x: muscle.x,
      y: muscle.y,
      entries: muscle.entries.map((entry) => ({
        itemId: entry.itemId,
        source: entry.source,
        hours: entry.hours,
        qty: entry.qty,
        label: entry.label,
      })),
    })),
    flowLinks: board.flowLinks,
    muscleLinks: board.muscleLinks,
    lines: [],
  };
}

/** Canvas, catalog, attributes, and zone totals for one estimate. */
export function EstimateBuilder({
  jobRef,
  locked,
  onSaved,
}: {
  jobRef: string;
  locked: boolean;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const { user } = useCurrentUserState();
  const userId = user?.id ?? "";
  const { docks, setMode: setDockMode } = useBuilderDocks(userId);
  const key = ["estimate-builder", jobRef] as const;
  const boardQ = useQuery({
    queryKey: key,
    queryFn: () => loadEstimateBuilder({ data: { ref: jobRef } }),
  });
  const board = boardQ.data as Board | undefined;
  const editable = Boolean(board?.canEdit) && !locked;
  const [pane, setPane] = useState<PhonePane>("canvas");
  const [side, setSide] = useState<SideTab>("item");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<number | null>(null);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [clip, setClip] = useState<{ kind: "area" | "system" | "zone" | "shell"; id: number } | null>(null);
  const [renameAsk, setRenameAsk] = useState<{ kind: "area" | "system" | "zone" | "shell"; id: number; name: string; x: number; y: number } | null>(null);
  const [deleteAsk, setDeleteAsk] = useState<{ kind: "area" | "system" | "zone" | "shell"; id: number; name: string; x: number; y: number } | null>(null);
  const [openShellId, setOpenShellId] = useState<number | null>(null);
  const [rule, setRule] = useState("");
  const [notice, setNotice] = useState("");
  const [needle, setNeedle] = useState("");
  const [typed, setTyped] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [mounted, setMounted] = useState(false);
  const selected = board?.items.find((item) => item.id === selectedId) ?? null;
  const [draft, setDraft] = useState<BuilderAttributes>(EMPTY);
  const [draftId, setDraftId] = useState<number | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  if ((selected?.id ?? null) !== draftId) {
    setDraftId(selected?.id ?? null);
    setDraft(selected ? attrsOf(selected) : EMPTY);
  }

  useEffect(() => {
    const timer = setTimeout(() => setNeedle(typed.trim()), 200);
    return () => clearTimeout(timer);
  }, [typed]);
  useEffect(() => setMounted(true), []);

  const libraryQ = useQuery({
    queryKey: ["builder-library", needle, kind],
    queryFn: () =>
      listParts({
        data: {
          q: needle,
          limit: 40,
          ...(kind === "all" ? {} : { assemblies: kind === "assembly" }),
        },
      }),
  });

  const auto = useAutoSave({
    value: draft,
    saved: selected && draftId === selected.id ? attrsOf(selected) : draft,
    enabled: editable && selected != null && draftId === selected.id,
    equals: sameAttrs,
    onSave: async (next) => {
      const item = selectedRef.current;
      if (!item) return;
      const nextBoard = await updateBuilderItem({
        data: { ref: jobRef, itemId: item.id, ...attributesFromSource(next) },
      });
      qc.setQueryData(key, nextBoard);
      setRule("");
    },
  });

  function remember(next: Board) {
    qc.setQueryData(key, next);
    setRule("");
  }

  const place = useMutation({
    mutationFn: (input: { partId: number; x: number; y: number; shellId: number | null; newShell?: boolean }) =>
      placeBuilderItem({ data: { ref: jobRef, ...input } }),
    onSuccess: (next) => {
      remember(next);
      const added = next.items[next.items.length - 1];
      if (added) setSelectedId(added.id);
      setPane("canvas");
    },
    onError: (err) => setRule(problem(err)),
  });
  const moveFrame = useMutation({
    mutationFn: (input: {
      kind: "area" | "system" | "zone" | "shell";
      id: number;
      x: number;
      y: number;
      still?: { kind: "area" | "system" | "zone" | "shell"; id: number }[];
      parentId?: number | null;
    }) => moveBuilderFrameAt({ data: { ref: jobRef, ...input, parentId: input.parentId ?? undefined } }),
    onSuccess: (next) => {
      remember(next);
      if (next.hint) setNotice(next.hint);
    },
    onError: (err) => setRule(problem(err)),
  });
  const copyFrame = useMutation({
    mutationFn: (input: {
      kind: "area" | "system" | "zone" | "shell";
      id: number;
      mode: "duplicate" | "paste" | "drop";
      targetKind?: "canvas" | "area" | "system" | "zone" | "shell";
      targetId?: number | null;
      x?: number;
      y?: number;
    }) => copyBuilderFrame({ data: { ref: jobRef, ...input } }),
    onSuccess: (next) => {
      remember(next);
      if (next.copiedKind && next.copiedId) setSelectedFrameId(`${next.copiedKind}-${next.copiedId}`);
    },
    onError: (err) => setRule(problem(err)),
  });
  const resizeFrame = useMutation({
    mutationFn: (input: {
      kind: "area" | "system" | "zone";
      id: number;
      x: number;
      y: number;
      width: number | null;
      height: number | null;
      autoFit: boolean;
    }) => resizeBuilderFrameAt({ data: { ref: jobRef, ...input } }),
    onSuccess: remember,
    onError: (err) => setRule(problem(err)),
  });
  const removeFrame = useMutation({
    mutationFn: (input: { kind: "area" | "system" | "zone" | "shell"; id: number; grantId: string }) =>
      deleteBuilderFrame({ data: { ref: jobRef, kind: input.kind, id: input.id, confirm: true, grantId: input.grantId } }),
    onSuccess: (next, input) => {
      const noted = majorCommitNote(input.grantId, next.proof, "Deleted.");
      if (!noted.ok) {
        setRule(noted.text);
        return;
      }
      remember(next);
      setNotice(noted.text);
      setDeleteAsk(null);
      setSelectedFrameId(null);
    },
    onError: (err) => setRule(problem(err)),
  });
  const flow = useMutation({
    mutationFn: (input: { kind: "shell" | "system"; fromId: number; toId: number }) =>
      linkBuilderFlow({ data: { ref: jobRef, ...input } }),
    onSuccess: remember,
    onError: (err) => setRule(problem(err)),
  });
  const unlinkFlow = useMutation({
    mutationFn: (linkId: number) => unlinkBuilderFlow({ data: { ref: jobRef, linkId } }),
    onSuccess: (next) => {
      remember(next);
      setSelectedLinkId(null);
    },
    onError: (err) => setRule(problem(err)),
  });
  const unlinkMuscle = useMutation({
    mutationFn: (linkId: number) => unlinkBuilderMuscleLink({ data: { ref: jobRef, linkId } }),
    onSuccess: (next) => {
      remember(next);
      setSelectedLinkId(null);
    },
    onError: (err) => setRule(problem(err)),
  });
  const addFrame = useMutation({
    mutationFn: (input: { kind: "area" | "system" | "zone"; parentId?: number }) =>
      createBuilderFrame({ data: { ref: jobRef, ...input } }),
    onSuccess: remember,
    onError: (err) => setRule(problem(err)),
  });
  const addShell = useMutation({
    mutationFn: (zoneId?: number) => createBuilderShell({ data: { ref: jobRef, ...(zoneId ? { zoneId } : {}) } }),
    onSuccess: (next) => {
      remember(next);
      setSelectedId(null);
      setSelectedLinkId(null);
      setSelectedFrameId(`shell-${next.shellId}`);
      setSide("item");
    },
    onError: (err) => setRule(problem(err)),
  });
  function placePart(partId: number, x: number, y: number, shellId: number | null, board: Board) {
    const plan = partPlacePlan({ shellId, shellCount: board.shells.length });
    if (plan === "pick-shell") {
      setRule(DROP_ON_SHELL_MESSAGE);
      return;
    }
    place.mutate({ partId, x, y, shellId: plan === "place" ? shellId : null, ...(plan === "new-shell" ? { newShell: true } : {}) });
  }
  const unlink = useMutation({
    mutationFn: (linkId: number) => unlinkBuilderItems({ data: { ref: jobRef, linkId } }),
    onSuccess: (next) => {
      remember(next);
      setSelectedLinkId(null);
    },
    onError: (err) => setRule(problem(err)),
  });
  const remove = useMutation({
    mutationFn: (itemId: number) => removeBuilderItemFromCanvas({ data: { ref: jobRef, itemId } }),
    onSuccess: (next) => {
      remember(next);
      setSelectedId(null);
    },
    onError: (err) => setRule(problem(err)),
  });
  const saveLines = useMutation({
    mutationFn: async () => {
      const item = selectedRef.current;
      if (editable && item && draftId === item.id && !sameAttrs(draft, attrsOf(item))) {
        const next = await updateBuilderItem({
          data: { ref: jobRef, itemId: item.id, ...attributesFromSource(draft) },
        });
        qc.setQueryData(key, next);
      }
      return saveBuilderToEstimate({ data: { ref: jobRef } });
    },
    onSuccess: (next) => {
      remember(next);
      setNotice(next.written === 1 ? "Saved 1 line." : `Saved ${next.written} lines.`);
      onSaved();
    },
    onError: (err) => setRule(problem(err)),
  });

  if (boardQ.isPending) {
    return <p className="px-1 py-6 text-sm text-muted">Loading builder…</p>;
  }
  if (boardQ.isError || !board) {
    return <p className="px-1 py-6 text-sm text-danger">{problem(boardQ.error)}</p>;
  }

  const totals = zoneTotals(
    board.items.map((item) =>
      item.id === selected?.id && draftId === item.id
        ? { powerZone: draft.powerZone, loadAmps: draft.loadAmps, loadType: draft.loadType }
        : item,
    ),
  );
  const showSide: SideTab = pane === "zones" ? "zones" : side;
  const simple = isSimpleBoard(board);
  const openShell = openShellId == null ? null : (board.shells.find((row) => row.id === openShellId) ?? null);

  return (
    <div data-testid="builder-desk" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface max-md:pb-16">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-2 py-1.5">
        <h2 className="text-sm font-semibold">Builder</h2>
        <BuilderWalkthroughHelp />
        {editable ? null : <span className="text-xs text-muted">View only</span>}
        <SaveStatus status={auto.status} onRetry={auto.retry} />
        {notice ? <span className="text-xs text-ok">{notice}</span> : null}
        {rule ? (
          <p role="alert" data-testid="builder-rule" className="min-w-0 flex-1 truncate text-xs text-danger">
            {rule}
          </p>
        ) : <span className="flex-1" />}
        {selectedLinkId != null && editable ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              const flowLink = board.flowLinks.some((row) => row.id === selectedLinkId);
              const muscle = board.muscleLinks.some((row) => row.id === selectedLinkId);
              if (flowLink) unlinkFlow.mutate(selectedLinkId);
              else if (muscle) unlinkMuscle.mutate(selectedLinkId);
              else unlink.mutate(selectedLinkId);
            }}
          >
            Remove link
          </Button>
        ) : null}
        {editable ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-help="builder-add-shell"
            disabled={addShell.isPending}
            onClick={() => addShell.mutate(zoneForNewShell(board, selectedFrameId) ?? undefined)}
          >
            Add shell
          </Button>
        ) : null}
        {editable ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => addFrame.mutate({ kind: "area" })}>
            Add area
          </Button>
        ) : null}
        {board.canLoadLines && !locked ? (
          <LoadLinesButton
            jobRef={jobRef}
            rebuild={board.shells.length === 0 && board.items.length > 0}
            onLoaded={(next) => {
              remember(next);
              setNotice(loadNotice(next));
              onSaved();
            }}
          />
        ) : null}
        <Button type="button" size="sm" data-help="builder-save" disabled={!editable || saveLines.isPending} onClick={() => saveLines.mutate()}>
          {saveLines.isPending ? "Saving…" : "Save to estimate"}
        </Button>
      </div>
      <div className="flex shrink-0 gap-1 px-2 py-1 md:hidden" role="tablist" aria-label="Builder">
        {(
          [
            ["library", "Library"],
            ["canvas", "Canvas"],
            ["item", "Item"],
            ["zones", "Zones"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={pane === id}
            className={cn("h-11 flex-1 rounded-sm text-sm", pane === id ? "bg-raised text-fg" : "text-muted")}
            onClick={() => {
              setPane(id);
              if (id === "zones") setSide("zones");
              if (id === "item" && side === "zones") setSide("item");
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        className="grid min-h-0 flex-1 grid-cols-1 md:[grid-template-columns:var(--builder-cols)]"
        style={
          {
            "--builder-cols": `${docks.library === "pinned" ? "13.5rem" : "1.75rem"} minmax(0,1fr) ${docks.inspector === "pinned" ? "16.5rem" : "1.75rem"}`,
          } as CSSProperties
        }
      >
        <BuilderDock
          side="library"
          mode={docks.library}
          onMode={(mode) => setDockMode("library", mode)}
          label="Parts"
          rail="Parts"
          className={cn(pane === "library" ? "flex" : "hidden", "md:flex")}
        >
        <section data-testid="builder-library" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 space-y-1 border-b border-border p-2">
            <Input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder="Part or assembly"
              aria-label="Search catalog"
              className="h-9"
              data-testid="builder-search"
            />
            <div className="flex gap-1" role="group" aria-label="Catalog">
              {(
                [
                  ["all", "All"],
                  ["part", "Parts"],
                  ["assembly", "Assemblies"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={kind === id}
                  className={cn("h-8 flex-1 rounded-sm text-xs", kind === id ? "bg-raised text-fg" : "text-muted")}
                  onClick={() => setKind(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {libraryQ.isPending ? <p className="px-2 py-3 text-xs text-muted">Loading catalog…</p> : null}
            {libraryQ.isError ? <p className="px-2 py-3 text-xs text-danger">{problem(libraryQ.error)}</p> : null}
            {libraryQ.data && libraryQ.data.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted">No matching parts.</p>
            ) : null}
            <ul>
              {(libraryQ.data ?? []).map((part) => (
                <LibraryRow
                  key={`${part.id}-${part.priceList ?? ""}`}
                  part={part}
                  editable={editable}
                  onPlace={() => {
                    const shellId = selectedFrameId?.startsWith("shell-") ? Number(selectedFrameId.slice(6)) : 0;
                    const point = stackedPlacePoint(board.items.length);
                    placePart(part.id, point.x, point.y, shellId || null, board);
                  }}
                />
              ))}
            </ul>
          </div>
        </section>
        </BuilderDock>
        <section
          className={cn(
            "relative min-h-[18rem]",
            pane === "canvas" ? "block h-[calc(100dvh-15rem)] md:h-full" : "hidden md:block md:h-full",
          )}
        >
          {mounted ? (
            <Suspense fallback={<div className="h-full" data-testid="builder-canvas" />}>
              <BuilderCanvas
                key={`${board.shells.length}-${board.zones.length}-${simple ? "simple" : "full"}`}
                frames={simple ? simpleViewFrames(frameNodes(board)) : frameNodes(board)}
                flowLinks={board.flowLinks}
                editable={editable}
                selectedLinkId={selectedLinkId}
                selectedFrameId={selectedFrameId}
                onSelectLink={(id) => {
                  setSelectedId(null);
                  setSelectedFrameId(null);
                  setSelectedLinkId(id);
                }}
                onSelectFrame={(id) => {
                  setSelectedId(null);
                  setSelectedLinkId(null);
                  setSelectedFrameId(id);
                  if (id) setSide("item");
                }}
                onOpenShell={(id) => setOpenShellId(id)}
                pinScope={{ userId, estimateRef: jobRef }}
                onMoveFrame={(kind, id, x, y, still, parentId) =>
                  moveFrame.mutateAsync({ kind, id, x, y, still: [...still], parentId })
                }
                clipboard={clip}
                onClipboard={setClip}
                onDuplicate={(kind, id) => copyFrame.mutate({ kind, id, mode: "duplicate" })}
                onPaste={(target, id) => {
                  if (!clip) return;
                  copyFrame.mutate({ kind: clip.kind, id: clip.id, mode: "paste", targetKind: target, targetId: id });
                }}
                onCopyDrop={(kind, id, x, y, target, targetId) => {
                  if (kind !== "area" && targetId == null) {
                    setRule(kind === "shell" ? "Drop the copy inside a zone." : kind === "zone" ? "Drop the copy inside a system." : "Drop the copy inside an area.");
                    return;
                  }
                  copyFrame.mutate({ kind, id, mode: "drop", x, y, targetKind: target, targetId });
                }}
                onRename={(kind, id, x, y) => {
                  const name =
                    kind === "area"
                      ? board.areas.find((row) => row.id === id)?.name
                      : kind === "system"
                        ? board.systems.find((row) => row.id === id)?.name
                        : kind === "zone"
                          ? board.zones.find((row) => row.id === id)?.name
                          : board.shells.find((row) => row.id === id)?.name;
                  setRenameAsk({ kind, id, name: name ?? "", x, y });
                }}
                onDelete={(kind, id, x, y) => {
                  const name =
                    kind === "area"
                      ? board.areas.find((row) => row.id === id)?.name
                      : kind === "system"
                        ? board.systems.find((row) => row.id === id)?.name
                        : kind === "zone"
                          ? board.zones.find((row) => row.id === id)?.name
                          : board.shells.find((row) => row.id === id)?.name;
                  setDeleteAsk({ kind, id, name: name ?? "", x, y });
                }}
                onResize={(kind, id, x, y, width, height) => resizeFrame.mutate({ kind, id, x, y, width, height, autoFit: false })}
                onAutoFit={(kind, id) => resizeFrame.mutate({ kind, id, x: 0, y: 0, width: null, height: null, autoFit: true })}
                onConnectFrame={(kind, fromId, toId) => flow.mutate({ kind, fromId, toId })}
                onDropPart={(partId, x, y, shellId) => placePart(partId, x, y, shellId, board)}
              />
            </Suspense>
          ) : (
            <div className="h-full" data-testid="builder-canvas" />
          )}
        </section>
        <BuilderDock
          side="inspector"
          mode={docks.inspector}
          onMode={(mode) => setDockMode("inspector", mode)}
          peekKey={selectedFrameId}
          label="Item"
          rail="Item"
          className={cn(pane === "item" || pane === "zones" ? "flex" : "hidden", "md:flex")}
        >
        <aside data-testid="builder-side" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          <div className="flex shrink-0 gap-1 border-b border-border p-1" role="tablist" aria-label="Item">
            {(
              [
                ["item", "Item"],
                ["flow", "Flow"],
                ["zones", "Zones"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={showSide === id}
                className={cn("h-8 flex-1 rounded-sm text-xs", showSide === id ? "bg-raised text-fg" : "text-muted")}
                onClick={() => {
                  setSide(id);
                  if (id === "zones") setPane("zones");
                  else setPane("item");
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {showSide === "zones" ? (
            <ZoneList totals={totals} />
          ) : selectedFrameId?.startsWith("shell-") ? (
            <ShellInspector
              jobRef={jobRef}
              shell={board.shells.find((row) => `shell-${row.id}` === selectedFrameId) ?? null}
              zones={board.zones}
              items={board.items}
              muscles={board.muscles}
              editable={editable}
              onSaved={remember}
              onError={(message) => setRule(message)}
            />
          ) : selectedFrameId?.startsWith("zone-") ? (
            <ParentInspector
              kind="zone"
              jobRef={jobRef}
              row={board.zones.find((row) => `zone-${row.id}` === selectedFrameId) ?? null}
              parents={board.systems.map((row) => ({ id: row.id, name: row.name }))}
              editable={editable}
              onSaved={remember}
              onError={(message) => setRule(message)}
              onAddShell={(zoneId) => addShell.mutate(zoneId)}
              onDelete={() => {
                const row = board.zones.find((item) => `zone-${item.id}` === selectedFrameId);
                if (row) setDeleteAsk({ kind: "zone", id: row.id, name: row.name, ...dialogSpot() });
              }}
            />
          ) : selectedFrameId?.startsWith("system-") ? (
            <ParentInspector
              kind="system"
              jobRef={jobRef}
              row={board.systems.find((row) => `system-${row.id}` === selectedFrameId) ?? null}
              parents={board.areas.map((row) => ({ id: row.id, name: row.name }))}
              editable={editable}
              onSaved={remember}
              onError={(message) => setRule(message)}
              onDelete={() => {
                const row = board.systems.find((item) => `system-${item.id}` === selectedFrameId);
                if (row) setDeleteAsk({ kind: "system", id: row.id, name: row.name, ...dialogSpot() });
              }}
            />
          ) : selectedFrameId?.startsWith("area-") ? (
            <ParentInspector
              kind="area"
              jobRef={jobRef}
              row={board.areas.find((row) => `area-${row.id}` === selectedFrameId) ?? null}
              parents={[]}
              editable={editable}
              onSaved={remember}
              onError={(message) => setRule(message)}
              onDelete={() => {
                const row = board.areas.find((item) => `area-${item.id}` === selectedFrameId);
                if (row) setDeleteAsk({ kind: "area", id: row.id, name: row.name, ...dialogSpot() });
              }}
            />
          ) : selectedFrameId?.startsWith("muscle-") ? (
            <MuscleInspector
              jobRef={jobRef}
              muscle={board.muscles.find((row) => `muscle-${row.id}` === selectedFrameId) ?? null}
              muscles={board.muscles}
              items={board.items}
              editable={editable}
              onSaved={remember}
              onError={(message) => setRule(message)}
            />
          ) : selected && draftId === selected.id ? (
            showSide === "flow" ? (
              <FlowFields
                draft={draft}
                links={board.links.filter((row) => row.fromId === selected.id || row.toId === selected.id)}
                items={board.items}
                editable={editable}
                onChange={setDraft}
                onBlur={auto.onBlur}
                onUnlink={(linkId) => unlink.mutate(linkId)}
              />
            ) : (
              <ItemFields
                item={selected}
                draft={draft}
                editable={editable}
                pending={remove.isPending}
                onChange={setDraft}
                onBlur={auto.onBlur}
                onRemove={() => remove.mutate(selected.id)}
              />
            )
          ) : (
            <p className="px-2 py-3 text-xs text-muted">Select an item on the canvas.</p>
          )}
        </aside>
        </BuilderDock>
      </div>
      {openShell ? (
        <ShellPopout
          jobRef={jobRef}
          shell={openShell}
          items={board.items}
          muscles={board.muscles}
          editable={editable}
          lineOrder={board.lineOrder ?? []}
          onClose={() => setOpenShellId(null)}
          onSaved={(next) => {
            remember(next);
            setNotice(BUILDER_WORKING_COPY_NOTE);
          }}
          onLinesOrdered={(job) => {
            qc.setQueryData(["job", job.number], job);
            void qc.invalidateQueries({ queryKey: key });
          }}
        />
      ) : null}
      {renameAsk ? (
        <BuilderRenameDialog
          label={renameAsk.kind}
          name={renameAsk.name}
          x={renameAsk.x}
          y={renameAsk.y}
          onCancel={() => setRenameAsk(null)}
          onSave={(name) => {
            const trimmed = name.trim();
            if (!trimmed) return;
            const ask = renameAsk;
            const save =
              ask.kind === "area"
                ? updateBuilderArea({ data: { ref: jobRef, areaId: ask.id, name: trimmed } })
                : ask.kind === "system"
                  ? updateBuilderSystem({
                      data: {
                        ref: jobRef,
                        systemId: ask.id,
                        name: trimmed,
                        areaId: board.systems.find((row) => row.id === ask.id)?.areaId ?? 0,
                      },
                    })
                  : ask.kind === "zone"
                    ? updateBuilderZone({
                        data: {
                          ref: jobRef,
                          zoneId: ask.id,
                          name: trimmed,
                          systemId: board.zones.find((row) => row.id === ask.id)?.systemId ?? 0,
                        },
                      })
                    : updateBuilderShell({
                        data: {
                          ref: jobRef,
                          shellId: ask.id,
                          name: trimmed,
                          shellType: board.shells.find((row) => row.id === ask.id)?.shellType ?? "conveyor",
                          zoneId: board.shells.find((row) => row.id === ask.id)?.zoneId ?? 0,
                          attributes: board.shells.find((row) => row.id === ask.id)?.attributes ?? [],
                        },
                      });
            void save
              .then((next) => {
                remember(next as Board);
                setRenameAsk(null);
              })
              .catch((err: unknown) => setRule(problem(err)));
          }}
        />
      ) : null}
      {deleteAsk ? (
        <BuilderDeleteDialog
          title={`Delete ${deleteAsk.name || deleteAsk.kind}`}
          summary={deleteSummary(deleteAsk.kind, deleteAsk.name, contentCounts(copyBoard(board), deleteAsk.kind, deleteAsk.id))}
          needsStep={deleteNeedsStep(deleteAsk.kind, contentCounts(copyBoard(board), deleteAsk.kind, deleteAsk.id))}
          scope={`${board.projectId ?? 0}:${deleteAsk.id}`}
          x={deleteAsk.x}
          y={deleteAsk.y}
          pending={removeFrame.isPending}
          onCancel={() => setDeleteAsk(null)}
          onDelete={(grantId) => removeFrame.mutate({ kind: deleteAsk.kind, id: deleteAsk.id, grantId })}
        />
      ) : null}
    </div>
  );
}

function loadNotice(counts: LoadCounts): string {
  const loaded = counts.loaded === 1 ? "Loaded 1 line." : `Loaded ${counts.loaded} lines.`;
  const purchased =
    counts.skippedPurchased === 1
      ? "1 purchased line stayed as it is."
      : `${counts.skippedPurchased} purchased lines stayed as they are.`;
  const already =
    counts.alreadyInBuilder === 1 ? "1 was already on the canvas." : `${counts.alreadyInBuilder} were already on the canvas.`;
  const base = `${loaded} ${purchased} ${already}`;
  return counts.builtShells ? `${base} Shell tiles are on the canvas. Labor stays inside each shell.` : base;
}

function placeLoadPopover(anchor: HTMLElement, pop: HTMLElement, width: number) {
  const rect = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  pop.style.left = `${left}px`;
  pop.style.width = `${width}px`;
  pop.style.top = `${rect.bottom + 4}px`;
  const height = pop.offsetHeight;
  if (rect.bottom + 4 + height > window.innerHeight - 8 && rect.top - height - 4 > 8) {
    pop.style.top = `${rect.top - height - 4}px`;
  }
}

/** Confirm sits beside Load. It is a top-layer popover, so the canvas scroll does not scroll it. */
function LoadLinesButton({
  jobRef,
  rebuild,
  onLoaded,
}: {
  jobRef: string;
  rebuild: boolean;
  onLoaded: (next: Board & LoadCounts) => void;
}) {
  const popId = useId().replace(/:/g, "");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState("");
  const load = useMutation({
    mutationFn: () => loadEstimateLinesIntoBuilder({ data: { ref: jobRef } }),
    onSuccess: (next) => {
      setMessage("");
      pop.current?.hidePopover();
      onLoaded(next);
    },
    onError: (err) => setMessage(problem(err)),
  });
  useEffect(() => {
    function onScroll(event: Event) {
      const target = event.target instanceof Node ? event.target : null;
      const node = pop.current;
      if (!node?.matches(":popover-open")) return;
      if (target && node.contains(target)) return;
      node.hidePopover();
    }
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);

  function close() {
    pop.current?.hidePopover();
  }

  function onDialogKey(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close();
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={popId}
        data-testid="builder-load-lines"
        className="inline-flex h-9 shrink-0 items-center rounded-sm border border-border bg-raised px-3 text-sm text-fg hover:border-border-strong"
      >
        Load estimate lines
      </button>
      <div
        ref={pop}
        id={popId}
        popover="auto"
        role="dialog"
        aria-label="Load estimate lines"
        data-testid="builder-load-pop"
        className="fixed inset-auto m-0 w-auto max-w-[calc(100vw-1rem)] rounded-md border border-border bg-surface p-2 text-fg shadow-lg"
        onToggle={(event) => {
          const toggle = event as ToggleEvent<HTMLDivElement>;
          if (toggle.newState !== "open" || !btn.current) return;
          setMessage("");
          placeLoadPopover(btn.current, event.currentTarget, 288);
          queueMicrotask(() => yes.current?.focus());
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (load.isPending) return;
            load.mutate();
          }}
          onKeyDown={onDialogKey}
        >
          <p className="text-xs leading-snug" data-testid="builder-load-note">
            {rebuild
              ? "Blocks already on the canvas stay. This builds an Area, a System, Zones, and one Shell tile per section. Labor stays inside each shell. It does not add a second copy. Purchased lines stay as they are."
              : "This adds one block for each existing line and puts it in the shell for that line's section. The Builder will own those lines. Removing a block later removes its line on Save. Purchased lines stay as they are."}
          </p>
          {message ? (
            <p className="mt-1 text-[10px] text-danger" role="alert">
              {message}
            </p>
          ) : null}
          <span className="mt-2 inline-flex gap-2">
            <button
              ref={yes}
              type="submit"
              className="text-xs text-fg disabled:text-muted"
              data-testid="builder-load-confirm"
              disabled={load.isPending}
            >
              {load.isPending ? "Loading…" : "Load lines"}
            </button>
            <button type="button" className="text-xs text-muted" data-testid="builder-load-cancel" onClick={close}>
              Cancel
            </button>
          </span>
        </form>
      </div>
    </>
  );
}

function LibraryRow({
  part,
  editable,
  onPlace,
}: {
  part: CatalogPart;
  editable: boolean;
  onPlace: () => void;
}) {
  const name = part.description.trim() || part.partNumber;
  return (
    <li
      className="flex items-center gap-1 border-b border-border px-2 py-1"
      draggable={editable}
      onDragStart={(event) => {
        event.dataTransfer.setData("application/crok-part", String(part.id));
        event.dataTransfer.setData("text/plain", String(part.id));
        event.dataTransfer.effectAllowed = "copy";
      }}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{name}</div>
        <div className="truncate text-[11px] text-muted">
          {part.partNumber || "No part number"}
          {part.isAssembly ? " · Assembly" : ""}
        </div>
      </div>
      {editable ? (
        <button type="button" className="h-8 shrink-0 px-2 text-xs text-muted hover:text-fg" onClick={onPlace}>
          Place
        </button>
      ) : null}
    </li>
  );
}

function ItemFields({
  item,
  draft,
  editable,
  pending,
  onChange,
  onBlur,
  onRemove,
}: {
  item: BuilderItem;
  draft: BuilderAttributes;
  editable: boolean;
  pending: boolean;
  onChange: (next: BuilderAttributes) => void;
  onBlur: () => void;
  onRemove: () => void;
}) {
  const caps = padCaps(draft.capabilities);
  return (
    <div className="space-y-2 p-2" data-testid="builder-attributes" onBlur={onBlur}>
      <p className="truncate text-xs text-muted">{item.partNumber || item.name}</p>
      <div className="grid grid-cols-[minmax(0,1fr)_5rem] items-end gap-1">
        <Field label="Belongs to">
          <Input
            value={draft.belongsTo}
            disabled={!editable}
            maxLength={80}
            className="h-8"
            aria-label="Belongs to"
            onChange={(event) => onChange({ ...draft, belongsTo: event.target.value })}
          />
        </Field>
        <Field label="Qty">
          <Input
            value={String(draft.qty)}
            disabled={!editable}
            inputMode="decimal"
            className="h-8 px-2"
            aria-label="Quantity"
            data-testid="builder-qty"
            onChange={(event) => {
              const text = event.target.value.trim();
              const n = Number(text);
              if (text !== "" && (!Number.isFinite(n) || n <= 0)) return;
              onChange({ ...draft, qty: text === "" ? 1 : n });
            }}
          />
        </Field>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.75rem] items-end gap-1">
        <Field label="Power zone">
          <Input
            value={draft.powerZone}
            disabled={!editable}
            maxLength={80}
            className="h-8"
            aria-label="Power zone"
            onChange={(event) => onChange({ ...draft, powerZone: event.target.value })}
          />
        </Field>
        <Field label="Amps">
          <Input
            value={String(draft.loadAmps)}
            disabled={!editable}
            inputMode="decimal"
            className="h-8 px-2"
            aria-label="Load amps"
            onChange={(event) => {
              const text = event.target.value.trim();
              const n = Number(text);
              if (text !== "" && (!Number.isFinite(n) || n < 0)) return;
              onChange({ ...draft, loadAmps: text === "" ? 0 : n });
            }}
          />
        </Field>
        <div>
          <span className="text-[11px] text-muted">Type</span>
          <div className="flex h-8 overflow-hidden rounded-sm border border-border" role="group" aria-label="Load type">
            {(["AC", "DC"] as const).map((type) => (
              <button
                key={type}
                type="button"
                disabled={!editable}
                aria-pressed={draft.loadType === type}
                className={cn("w-9 text-xs", draft.loadType === type ? "bg-raised text-fg" : "text-muted")}
                onClick={() => onChange({ ...draft, loadType: type })}
              >
                {type}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-[11px] text-muted">Capabilities</p>
        {caps.map((row, index) => (
          <div key={index} className="grid grid-cols-2 gap-1">
            <Input
              value={row.key}
              disabled={!editable}
              maxLength={80}
              placeholder="Name"
              aria-label={`Capability ${index + 1} name`}
              className="h-8"
              onChange={(event) => onChange({ ...draft, capabilities: editCap(caps, index, { ...row, key: event.target.value }) })}
            />
            <Input
              value={row.value}
              disabled={!editable}
              maxLength={80}
              placeholder="Value"
              aria-label={`Capability ${index + 1} value`}
              className="h-8"
              onChange={(event) => onChange({ ...draft, capabilities: editCap(caps, index, { ...row, value: event.target.value }) })}
            />
          </div>
        ))}
      </div>
      {editable ? (
        <Button type="button" size="sm" variant="danger" disabled={pending} onClick={onRemove}>
          Remove from canvas
        </Button>
      ) : null}
    </div>
  );
}

function FlowFields({
  draft,
  links,
  items,
  editable,
  onChange,
  onBlur,
  onUnlink,
}: {
  draft: BuilderAttributes;
  links: BuilderLink[];
  items: readonly BuilderItem[];
  editable: boolean;
  onChange: (next: BuilderAttributes) => void;
  onBlur: () => void;
  onUnlink: (linkId: number) => void;
}) {
  const nameOf = (id: number) => {
    const item = items.find((row) => row.id === id);
    return item ? item.partNumber || item.name : "Item";
  };
  return (
    <div className="space-y-2 p-2" onBlur={onBlur}>
      <div className="grid grid-cols-2 gap-2">
        <SlotColumn
          label="Receives from"
          values={draft.receives}
          editable={editable}
          onChange={(receives) => onChange({ ...draft, receives })}
        />
        <SlotColumn
          label="Sends to"
          values={draft.sends}
          editable={editable}
          onChange={(sends) => onChange({ ...draft, sends })}
        />
      </div>
      {links.length ? (
        <ul className="space-y-1">
          {links.map((link) => (
            <li key={link.id} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate">
                {nameOf(link.fromId)} → {nameOf(link.toId)}
              </span>
              {editable ? (
                <button type="button" className="text-muted hover:text-danger" onClick={() => onUnlink(link.id)}>
                  Remove
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">Drag from a handle to draw a link.</p>
      )}
    </div>
  );
}

function SlotColumn({
  label,
  values,
  editable,
  onChange,
}: {
  label: string;
  values: string[];
  editable: boolean;
  onChange: (next: string[]) => void;
}) {
  const slots = [...values];
  while (slots.length < 5) slots.push("");
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted">{label}</p>
      {slots.slice(0, 5).map((value, index) => (
        <Input
          key={index}
          value={value}
          disabled={!editable}
          maxLength={80}
          aria-label={`${label} ${index + 1}`}
          className="h-8"
          onChange={(event) => {
            const next = slots.slice(0, 5);
            next[index] = event.target.value;
            onChange(next);
          }}
        />
      ))}
    </div>
  );
}

function ZoneList({ totals }: { totals: ReturnType<typeof zoneTotals> }) {
  return (
    <div className="p-2" data-testid="builder-zones">
      <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] gap-1 text-[11px] text-muted">
        <span>Zone</span>
        <span>AC</span>
        <span>DC</span>
      </div>
      {totals.length === 0 ? <p className="py-2 text-xs text-muted">Place a part to total the zones.</p> : null}
      <ul>
        {totals.map((row) => (
          <li key={row.zone} className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] gap-1 border-t border-border py-1 text-sm">
            <span className="truncate">{row.zone}</span>
            <span className="tabular-nums">{formatBuilderAmps(row.ac)}</span>
            <span className="tabular-nums">{formatBuilderAmps(row.dc)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="text-[11px] text-muted">{label}</span>
      {children}
    </label>
  );
}

function frameNodes(board: Board) {
  const boxes = layoutBoardFrames({
    areas: board.areas,
    systems: board.systems,
    zones: board.zones,
    shells: board.shells,
    flowLinks: board.flowLinks.filter((link) => link.kind === "shell").map((link) => ({ fromId: link.fromId, toId: link.toId })),
    items: board.items.map((item) => ({ shellId: item.shellId, x: item.x, y: item.y })),
    muscles: board.muscles,
  });
  return boxes.map((box) => ({
    ...box,
    summary: box.kind === "shell" ? shellSummary(board, box.refId) : "",
  }));
}

function shellSummary(board: Board, shellId: number): string {
  const shell = board.shells.find((row) => row.id === shellId);
  if (!shell) return "";
  const facts = shellTileFacts({
    shellType: shell.shellType,
    items: board.items
      .filter((item) => item.shellId === shellId)
      .map((item) => ({ id: item.id, qty: item.qty, unitCost: item.unitCost, loadAmps: item.loadAmps, loadType: item.loadType })),
    muscles: board.muscles
      .filter((muscle) => muscle.shellId === shellId)
      .map((muscle) => ({
        laborKey: muscle.laborKey,
        label: muscle.label,
        entries: muscle.entries.map((entry) => ({ itemId: entry.itemId, source: entry.source, hours: entry.hours })),
      })),
  });
  const hours = facts.hours.map((row) => `${row.label} ${formatBuilderHours(row.hours)}`).join(" · ");
  const power = [
    facts.ac == null ? "AC n/a" : `AC ${formatBuilderAmps(facts.ac)} A`,
    facts.dc == null ? "DC n/a" : `DC ${formatBuilderAmps(facts.dc)} A`,
    formatMoney(facts.materialCost),
  ].join(" · ");
  return [hours ? `${hours} h` : "", power].filter(Boolean).join("\n");
}

export function ShellInspector({
  jobRef,
  shell,
  zones,
  items,
  muscles,
  editable,
  onSaved,
  onError,
}: {
  jobRef: string;
  shell: BuilderShell | null;
  zones: readonly BuilderZone[];
  items: readonly BuilderItem[];
  muscles: readonly BuilderMuscle[];
  editable: boolean;
  onSaved: (next: Board) => void;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState(shell?.name ?? "");
  const [shellType, setShellType] = useState(shell?.shellType ?? "conveyor");
  const [zoneId, setZoneId] = useState(shell?.zoneId ?? 0);
  const [attributes, setAttributes] = useState<Capability[]>(shell?.attributes ?? []);
  const [shellKey, setShellKey] = useState(shell?.id ?? 0);
  if (shell && shell.id !== shellKey) {
    setShellKey(shell.id);
    setName(shell.name);
    setShellType(shell.shellType);
    setZoneId(shell.zoneId);
    setAttributes(shell.attributes.map((row) => ({ key: row.key, value: row.value })));
  }
  const draft = { name, shellType, zoneId, attributes };
  const saved = shell
    ? { name: shell.name, shellType: shell.shellType, zoneId: shell.zoneId, attributes: shell.attributes }
    : draft;
  const auto = useAutoSave({
    value: draft,
    saved,
    enabled: editable && shell != null && shellKey === shell.id,
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    onSave: async (next) => {
      if (!shell) return;
      const board = await updateBuilderShell({
        data: { ref: jobRef, shellId: shell.id, ...next },
      });
      onSaved(board as Board);
    },
  });
  if (!shell) return <p className="px-2 py-3 text-xs text-muted">Select a shell.</p>;
  const facts = shellTileFacts({
    shellType: shell.shellType,
    items: items
      .filter((item) => item.shellId === shell.id)
      .map((item) => ({ id: item.id, qty: item.qty, unitCost: item.unitCost, loadAmps: item.loadAmps, loadType: item.loadType })),
    muscles: muscles
      .filter((muscle) => muscle.shellId === shell.id)
      .map((muscle) => ({
        laborKey: muscle.laborKey,
        label: muscle.label,
        entries: muscle.entries.map((entry) => ({ itemId: entry.itemId, source: entry.source, hours: entry.hours })),
      })),
  });
  const rows = attributes.length ? attributes : [{ key: "", value: "" }];
  return (
    <div className="space-y-2 p-2" data-testid="builder-shell-inspector" onBlur={auto.onBlur}>
      <p className="text-[11px] uppercase tracking-wide text-muted">Shell</p>
      <SaveStatus status={auto.status} onRetry={auto.retry} />
      <Field label="Name">
        <Input value={name} disabled={!editable} maxLength={80} className="h-8" aria-label="Shell name" onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Shell type">
        <select
          className="h-8 w-full rounded-sm border border-border bg-bg px-2 text-sm"
          aria-label="Shell type"
          disabled={!editable}
          value={shellType === "conveyor" || shellType === "general" ? shellType : "custom"}
          onChange={(event) => setShellType(event.target.value === "custom" ? "" : event.target.value)}
        >
          <option value="conveyor">Conveyor</option>
          <option value="general">General</option>
          <option value="custom">Custom</option>
        </select>
      </Field>
      {shellType !== "conveyor" && shellType !== "general" ? (
        <Field label="Custom type">
          <Input value={shellType} disabled={!editable} maxLength={40} className="h-8" aria-label="Custom shell type" onChange={(event) => setShellType(event.target.value)} />
        </Field>
      ) : null}
      <Field label="Zone">
        <select
          className="h-8 w-full rounded-sm border border-border bg-bg px-2 text-sm"
          aria-label="Shell zone"
          disabled={!editable}
          value={zoneId}
          onChange={(event) => setZoneId(Number(event.target.value))}
        >
          {zones.map((zone) => (
            <option key={zone.id} value={zone.id}>
              {zone.name}
            </option>
          ))}
        </select>
      </Field>
      <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs" data-testid="builder-shell-totals">
        {facts.hours.map((row) => (
          <div key={row.key} className="contents">
            <dt className="text-muted">{row.label}</dt>
            <dd className="tabular-nums">{formatBuilderHours(row.hours)} h</dd>
          </div>
        ))}
        <dt className="text-muted">AC amps</dt>
        <dd className="tabular-nums">{facts.ac == null ? "n/a" : formatBuilderAmps(facts.ac)}</dd>
        <dt className="text-muted">DC amps</dt>
        <dd className="tabular-nums">{facts.dc == null ? "n/a" : formatBuilderAmps(facts.dc)}</dd>
        <dt className="text-muted">Material</dt>
        <dd className="tabular-nums">{formatMoney(facts.materialCost)}</dd>
      </dl>
      <div className="space-y-1">
        <p className="text-[11px] text-muted">Attributes</p>
        {rows.map((row, index) => (
          <div key={index} className="grid grid-cols-2 gap-1">
            <Input
              value={row.key}
              disabled={!editable}
              maxLength={80}
              placeholder="Name"
              aria-label={`Attribute ${index + 1} name`}
              className="h-8"
              onChange={(event) => {
                const next = rows.map((item) => ({ ...item }));
                const current = next[index];
                if (!current) return;
                next[index] = { ...current, key: event.target.value };
                setAttributes(next);
              }}
            />
            <Input
              value={row.value}
              disabled={!editable}
              maxLength={80}
              placeholder="Value"
              aria-label={`Attribute ${index + 1} value`}
              className="h-8"
              onChange={(event) => {
                const next = rows.map((item) => ({ ...item }));
                const current = next[index];
                if (!current) return;
                next[index] = { ...current, value: event.target.value };
                setAttributes(next);
              }}
            />
          </div>
        ))}
        {editable && rows.length < 12 ? (
          <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => setAttributes([...rows, { key: "", value: "" }])}>
            Add attribute
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ParentInspector({
  kind,
  jobRef,
  row,
  parents,
  editable,
  onSaved,
  onError,
  onDelete,
  onAddShell,
}: {
  kind: "area" | "system" | "zone";
  jobRef: string;
  row: { id: number; name: string; areaId?: number; systemId?: number } | null;
  parents: readonly { id: number; name: string }[];
  editable: boolean;
  onSaved: (next: Board) => void;
  onError: (message: string) => void;
  onDelete?: () => void;
  onAddShell?: (zoneId: number) => void;
}) {
  const [name, setName] = useState(row?.name ?? "");
  const parentNow = kind === "system" ? row?.areaId ?? 0 : kind === "zone" ? row?.systemId ?? 0 : 0;
  const [parentId, setParentId] = useState(parentNow);
  const [rowId, setRowId] = useState(row?.id ?? 0);
  if (row && row.id !== rowId) {
    setRowId(row.id);
    setName(row.name);
    setParentId(kind === "system" ? row.areaId ?? 0 : kind === "zone" ? row.systemId ?? 0 : 0);
  }
  const save = useMutation({
    mutationFn: async () => {
      if (!row) return null;
      if (kind === "area") return updateBuilderArea({ data: { ref: jobRef, areaId: row.id, name } });
      if (kind === "system") return updateBuilderSystem({ data: { ref: jobRef, systemId: row.id, name, areaId: parentId } });
      return updateBuilderZone({ data: { ref: jobRef, zoneId: row.id, name, systemId: parentId } });
    },
    onSuccess: (next) => {
      if (next) onSaved(next as Board);
    },
    onError: (err) => onError(problem(err)),
  });
  if (!row) return <p className="px-2 py-3 text-xs text-muted">Select a frame.</p>;
  const label = kind === "area" ? "Area" : kind === "system" ? "System" : "Zone";
  const parentLabel = kind === "system" ? "Area" : kind === "zone" ? "System" : "";
  return (
    <div className="space-y-2 p-2" data-testid={`builder-${kind}-inspector`}>
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <Field label="Name">
        <Input value={name} disabled={!editable} maxLength={80} className="h-8" aria-label={`${label} name`} onChange={(event) => setName(event.target.value)} />
      </Field>
      {parentLabel ? (
        <Field label={parentLabel}>
          <select
            className="h-8 w-full rounded-sm border border-border bg-bg px-2 text-sm"
            aria-label={`${label} parent`}
            disabled={!editable}
            value={parentId}
            onChange={(event) => setParentId(Number(event.target.value))}
          >
            {parents.map((parent) => (
              <option key={parent.id} value={parent.id}>
                {parent.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {editable ? (
        <Button type="button" size="sm" disabled={save.isPending || name.trim() === row.name && parentId === parentNow} onClick={() => save.mutate()}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      ) : null}
      {editable && kind !== "area" ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            void createBuilderFrame({ data: { ref: jobRef, kind, parentId: parentId || parents[0]?.id } })
              .then((next) => onSaved(next as Board))
              .catch((err: unknown) => onError(problem(err)));
          }}
        >
          Add {kind}
        </Button>
      ) : null}
      {editable && kind !== "zone" ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            void createBuilderFrame({ data: { ref: jobRef, kind: kind === "area" ? "system" : "zone", parentId: row.id } })
              .then((next) => onSaved(next as Board))
              .catch((err: unknown) => onError(problem(err)));
          }}
        >
          Add {kind === "area" ? "system" : "zone"}
        </Button>
      ) : null}
      {editable && kind === "zone" && onAddShell ? (
        <Button type="button" size="sm" variant="secondary" onClick={() => onAddShell(row.id)}>
          Add shell
        </Button>
      ) : null}
      {editable && onDelete ? (
        <Button type="button" size="sm" variant="danger" onClick={onDelete}>
          Delete {label.toLowerCase()}
        </Button>
      ) : null}
    </div>
  );
}

function MuscleInspector({
  jobRef,
  muscle,
  muscles,
  items,
  editable,
  onSaved,
  onError,
}: {
  jobRef: string;
  muscle: BuilderMuscle | null;
  muscles: readonly BuilderMuscle[];
  items: readonly BuilderItem[];
  editable: boolean;
  onSaved: (next: Board) => void;
  onError: (message: string) => void;
}) {
  const [pct, setPct] = useState("50");
  const [target, setTarget] = useState(0);
  const [openLabor, setOpenLabor] = useState<ReadonlySet<string>>(new Set());
  const [shownId, setShownId] = useState(muscle?.id ?? 0);
  if ((muscle?.id ?? 0) !== shownId) {
    setShownId(muscle?.id ?? 0);
    setOpenLabor(new Set());
  }
  if (!muscle) return <p className="px-2 py-3 text-xs text-muted">Select a muscle.</p>;
  const rows = rollUpMuscleEntries(muscle.entries, items);
  return (
    <div className="space-y-2 p-2" data-testid="builder-muscle-inspector">
      <p className="text-[11px] uppercase tracking-wide text-warn">Muscle</p>
      <p className="text-sm font-semibold">{muscle.label}</p>
      <ul className="space-y-1" data-testid="builder-muscle-labor">
        {rows.map((row) => {
          const expanded = row.count > 1 && openLabor.has(row.key);
          const only = row.count === 1 ? row.members[0] : undefined;
          const title = row.partNumber ? `${row.partNumber} ${row.description}` : row.description || row.members[0]?.label || "Item";
          return (
            <li key={row.key} data-testid="builder-labor-row">
              <div className="grid grid-cols-[minmax(0,1fr)_2.75rem_4.5rem] items-center gap-1 text-xs">
                <span className="flex min-w-0 items-center gap-1">
                  {row.count > 1 ? (
                    <button
                      type="button"
                      className="shrink-0 text-muted"
                      aria-expanded={expanded}
                      aria-label={expanded ? `Hide lines for ${title}` : `Show ${row.count} lines for ${title}`}
                      onClick={() =>
                        setOpenLabor((current) => {
                          const next = new Set(current);
                          if (next.has(row.key)) next.delete(row.key);
                          else next.add(row.key);
                          return next;
                        })
                      }
                    >
                      {expanded ? "▾" : "▸"}
                    </button>
                  ) : null}
                  <span className="truncate">
                    {row.partNumber ? <span className="mr-1 font-mono text-[10px] text-muted">{row.partNumber}</span> : null}
                    {row.description}
                  </span>
                  {row.count > 1 ? (
                    <span className="shrink-0 rounded-sm bg-bg px-1 font-mono text-[10px] text-muted" data-testid="builder-labor-count">
                      x{row.count}
                    </span>
                  ) : null}
                </span>
                <span className="text-right font-mono tabular-nums text-muted" data-testid="builder-labor-qty">
                  {formatBuilderQty(row.qty)}
                </span>
                {only ? (
                  <MuscleHourInput
                    entry={only}
                    laborKey={muscle.laborKey}
                    editable={editable}
                    jobRef={jobRef}
                    onSaved={onSaved}
                    onError={onError}
                  />
                ) : (
                  <span className="text-right font-mono tabular-nums" data-testid="builder-labor-hours">
                    {formatBuilderHours(row.hours)}
                  </span>
                )}
              </div>
              {expanded ? (
                <ul className="mt-1 space-y-1 pl-3" data-testid="builder-labor-members">
                  {row.members.map((member) => (
                    <li key={member.id} className="grid grid-cols-[minmax(0,1fr)_2.75rem_4.5rem] items-center gap-1 text-xs">
                      <span className="truncate text-muted">{member.label || member.description}</span>
                      <span className="text-right font-mono tabular-nums text-muted">{formatBuilderQty(member.qty)}</span>
                      <MuscleHourInput
                        entry={member}
                        laborKey={muscle.laborKey}
                        editable={editable}
                        jobRef={jobRef}
                        onSaved={onSaved}
                        onError={onError}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      {editable ? (
        <div className="space-y-1 border-t border-border pt-2">
          <p className="text-[11px] text-muted">Complement link</p>
          <select
            className="h-8 w-full rounded-sm border border-border bg-bg px-2 text-sm"
            aria-label="Complement muscle"
            value={target}
            onChange={(event) => setTarget(Number(event.target.value))}
          >
            <option value={0}>Pick a muscle</option>
            {muscles
              .filter((row) => row.id !== muscle.id)
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {row.label}
                </option>
              ))}
          </select>
          <Input value={pct} inputMode="numeric" className="h-8" aria-label="Complement percent" onChange={(event) => setPct(event.target.value)} />
          <Button
            type="button"
            size="sm"
            disabled={!target}
            onClick={() => {
              const complementPct = Number(pct);
              void linkBuilderMuscles({ data: { ref: jobRef, fromId: muscle.id, toId: target, complementPct } })
                .then((next) => onSaved(next as Board))
                .catch((err: unknown) => onError(problem(err)));
            }}
          >
            Link muscles
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function MuscleHourInput({
  entry,
  laborKey,
  editable,
  jobRef,
  onSaved,
  onError,
}: {
  entry: { id: number; itemId: number; source: "bucket" | "standalone"; hours: number; label: string; description: string };
  laborKey: string;
  editable: boolean;
  jobRef: string;
  onSaved: (next: Board) => void;
  onError: (message: string) => void;
}) {
  const name = entry.label || entry.description || "Item";
  return (
    <Input
      key={`${entry.id}-${entry.hours}`}
      defaultValue={formatBuilderHours(entry.hours)}
      disabled={!editable}
      inputMode="decimal"
      className="h-8 px-2"
      aria-label={`${name} hours`}
      onBlur={(event) => {
        const hours = Number(event.target.value);
        if (!Number.isFinite(hours) || hours < 0) return;
        void updateBuilderLocalLabor({
          data: { ref: jobRef, itemId: entry.itemId, laborKey, source: entry.source, hours },
        })
          .then((next) => onSaved(next as Board))
          .catch((err: unknown) => onError(problem(err)));
      }}
    />
  );
}

function padCaps(list: Capability[]): Capability[] {
  const out = list.map((row) => ({ key: row.key, value: row.value }));
  while (out.length < 5) out.push({ key: "", value: "" });
  return out.slice(0, 5);
}

function editCap(list: Capability[], index: number, next: Capability): Capability[] {
  const copy = list.map((row) => ({ key: row.key, value: row.value }));
  copy[index] = next;
  return copy;
}
