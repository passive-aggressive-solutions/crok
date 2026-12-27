import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import {
  cloneAssemblyBlock,
  createAssemblyBlock,
  setAssemblyBlockLock,
  updateAssemblyBlock,
} from "@/lib/assembly-block";
import { memberExtendedCost, memberRollupLabel } from "@/lib/catalog-editor";
import { formatMoney } from "@/lib/money";
import { defaultMemberBlockId, orderMemberBlocks } from "@/lib/part-member-blocks";
import { getAssembly, listParts, setPartMembers } from "@/lib/parts";
import type { AssemblyBlockRef, CatalogPart } from "@/lib/types";

type Draft = {
  componentId: number;
  qty: string;
  supplied: boolean;
  blockId: number | null;
  blockName: string;
  blockMode: "shop" | "zero" | "rate" | null;
  blockLocked: boolean;
  manual: boolean;
  sortOrder: number;
  part: CatalogPart;
};

function snap(rows: Draft[]) {
  return rows
    .map((row) => `${row.componentId}:${Number(row.qty) || 0}:${row.supplied ? 1 : 0}:${row.blockId ?? ""}:${row.sortOrder}`)
    .sort()
    .join(",");
}

function modeLabel(mode: string | null): string {
  if (mode === "zero") return "No MISC";
  if (mode === "rate") return "Custom";
  if (mode === "shop") return "Shop MISC";
  return "";
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}

export function PartMembers({
  partId,
  disabled,
  onRollup,
}: {
  partId: number;
  disabled?: boolean;
  onRollup?: (roll: { count: number; total: number }) => void;
}) {
  const qc = useQueryClient();
  const detailQ = useQuery({
    queryKey: ["assembly", partId],
    queryFn: () => getAssembly({ data: { id: partId } }),
  });
  const blocks = orderMemberBlocks(detailQ.data?.blocks ?? []);
  const blockTypes = detailQ.data?.blockTypes ?? [];
  const canEditBlocks = detailQ.data?.canEditBlocks === true && disabled !== true;
  const memberEdits = disabled !== true && (blocks.length === 0 || canEditBlocks);
  const [rows, setRows] = useState<Draft[]>([]);
  const [loaded, setLoaded] = useState("");
  const [q, setQ] = useState("");
  const [kitQ, setKitQ] = useState("");
  const [addBlock, setAddBlock] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [newName, setNewName] = useState("");
  const [newMode, setNewMode] = useState<"shop" | "zero">("shop");
  const [renameId, setRenameId] = useState<number | null>(null);
  const [renameName, setRenameName] = useState("");

  useEffect(() => {
    const next = (detailQ.data?.components ?? []).map((row) => ({
      componentId: row.componentId,
      qty: String(row.qty),
      supplied: row.customerSupplied === true,
      blockId: row.blockId ?? null,
      blockName: row.blockName ?? "",
      blockMode: row.blockMode ?? null,
      blockLocked: row.blockLocked === true,
      manual: row.manual === true,
      sortOrder: row.sortOrder ?? 0,
      part: {
        id: row.componentId,
        partNumber: row.partNumber,
        description: row.description,
        partType: row.partType,
        manufacturer: "",
        mfgPart: "",
        vendor: "",
        uom: row.uom,
        unitCost: row.unitCost,
        listPrice: row.unitCost,
        notes: "",
        active: true,
        isAssembly: false,
        isLocked: false,
        catalogs: [],
        section: "",
        unit: row.uom,
      } satisfies CatalogPart,
    }));
    setRows(next);
    setLoaded(snap(next));
    setConfirmClear(false);
    const choices = orderMemberBlocks(detailQ.data?.blocks ?? []);
    setAddBlock((current) => (current != null && choices.some((block) => block.id === current && !block.locked) ? current : defaultMemberBlockId(choices)));
  }, [detailQ.data]);

  const searchQ = useQuery({
    queryKey: ["member-search", partId, q],
    queryFn: () => listParts({ data: { q, limit: 20 } }),
    enabled: memberEdits && q.trim().length >= 2,
  });
  const dirty = snap(rows) !== loaded;
  const save = useMutation({
    mutationFn: (clear: boolean) =>
      setPartMembers({
        data: {
          id: partId,
          confirmClear: clear,
          components: rows.map((row) => ({
            componentId: row.componentId,
            qty: Number(row.qty) || 0,
            customerSupplied: row.supplied,
            blockId: row.blockId,
            sortOrder: row.sortOrder,
          })),
        },
      }),
    onSuccess: () => {
      setError(null);
      setConfirmClear(false);
      void qc.invalidateQueries({ queryKey: ["assembly", partId] });
      void qc.invalidateQueries({ queryKey: ["parts"] });
    },
    onError: (err) => setError(messageOf(err, "Could not save sub-parts")),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["assembly", partId] });
    void qc.invalidateQueries({ queryKey: ["parts"] });
  };
  const makeBlock = useMutation({
    mutationFn: () => createAssemblyBlock({ data: { assemblyId: partId, name: newName, mode: newMode } }),
    onSuccess: () => {
      setNewName("");
      setError(null);
      refresh();
    },
    onError: (err) => setError(messageOf(err, "Could not add that block")),
  });
  const copyBlock = useMutation({
    mutationFn: (blockId: number) => cloneAssemblyBlock({ data: { blockId } }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(messageOf(err, "Could not copy that block")),
  });
  const lockBlock = useMutation({
    mutationFn: (input: { blockId: number; locked: boolean }) => setAssemblyBlockLock({ data: input }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(messageOf(err, "Could not change the lock")),
  });
  const renameBlock = useMutation({
    mutationFn: (input: { blockId: number; name: string; mode: "shop" | "zero" | "rate" }) => updateAssemblyBlock({ data: input }),
    onSuccess: () => {
      setRenameId(null);
      setError(null);
      refresh();
    },
    onError: (err) => setError(messageOf(err, "Could not update that block")),
  });

  const rollTotal = memberExtendedCost(
    rows.filter((row) => !row.supplied).map((row) => ({ qty: Number(row.qty) || 0, unitCost: row.part.unitCost })),
  );
  useEffect(() => {
    if (!detailQ.isSuccess && rows.length === 0) return;
    onRollup?.({ count: rows.length, total: rollTotal });
  }, [detailQ.isSuccess, rows, rollTotal, onRollup]);

  function add(part: CatalogPart) {
    if (!memberEdits || part.id === partId) return;
    setRows((curr) => {
      const hit = curr.find((row) => row.componentId === part.id);
      if (hit) {
        if (hit.blockLocked) return curr;
        return curr.map((row) =>
          row.componentId === part.id ? { ...row, qty: String((Number(row.qty) || 0) + 1) } : row,
        );
      }
      const block = blocks.find((item) => item.id === addBlock) ?? null;
      if (block?.locked) return curr;
      const siblings = curr.filter((row) => row.blockId === (block?.id ?? null));
      const sortOrder = siblings.reduce((min, row) => Math.min(min, row.sortOrder), 0) - 1;
      const draft: Draft = {
        componentId: part.id,
        qty: "1",
        supplied: false,
        blockId: block?.id ?? null,
        blockName: block?.name ?? "",
        blockMode: block?.mode ?? null,
        blockLocked: false,
        manual: true,
        sortOrder,
        part,
      };
      return [draft, ...curr];
    });
    setQ("");
  }

  function move(componentId: number, dir: -1 | 1) {
    setRows((curr) => {
      const row = curr.find((item) => item.componentId === componentId);
      if (!row || row.blockLocked) return curr;
      const siblings = curr
        .filter((item) => item.blockId === row.blockId)
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder || a.componentId - b.componentId);
      const index = siblings.findIndex((item) => item.componentId === componentId);
      const next = index + dir;
      if (index < 0 || next < 0 || next >= siblings.length) return curr;
      const order = siblings.slice();
      const [item] = order.splice(index, 1);
      order.splice(next, 0, item!);
      const at = new Map(order.map((entry, i) => [entry.componentId, i]));
      return curr.map((entry) => (at.has(entry.componentId) ? { ...entry, sortOrder: at.get(entry.componentId)! } : entry));
    });
  }

  const needle = kitQ.trim().toLowerCase();
  const visible = needle
    ? rows.filter(
        (row) =>
          row.part.partNumber.toLowerCase().includes(needle) || row.part.description.toLowerCase().includes(needle),
      )
    : rows;
  const grouped = groupRows(visible, blocks);

  return (
    <div className="mt-2 flex min-h-0 max-h-80 flex-col overflow-hidden rounded-md border border-border bg-bg" data-testid="part-members">
      <div className="shrink-0 border-b border-border px-2 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[10px] font-medium uppercase tracking-wide text-muted">
            Sub-parts{rows.length ? ` · ${rows.length}` : ""}
          </p>
          {rows.length === 0 ? (
            <p className="text-xs text-muted">No sub-parts. This is a plain catalog item.</p>
          ) : (
            <p className="text-xs text-muted" data-testid="member-rollup-total">
              Sub-parts total {formatMoney(rollTotal)}
            </p>
          )}
          {rows.length > 12 ? (
            <Input
              className="ml-auto h-7 max-w-[12rem] text-xs"
              data-testid="member-find"
              value={kitQ}
              placeholder="Find on this kit"
              aria-label="Find part on assembly"
              onChange={(event) => setKitQ(event.target.value)}
            />
          ) : null}
        </div>
        {blocks.length > 0 && !canEditBlocks ? (
          <p className="mt-1 text-xs text-muted">Blocks are read-only. A Chief Estimator or higher can change them.</p>
        ) : null}
        {canEditBlocks ? (
          <div className="mt-2 flex flex-wrap items-end gap-2" data-testid="block-create">
            {blockTypes.length ? (
              <label className="text-[10px] uppercase tracking-wide text-muted">
                Type
                <Select
                  className="mt-0.5 h-7 w-40 text-xs normal-case"
                  aria-label="Block type"
                  value=""
                  onChange={(event) => {
                    const type = blockTypes.find((item) => item.name === event.target.value);
                    if (!type) return;
                    setNewName(type.name);
                    setNewMode(type.mode);
                  }}
                >
                  <option value="">Pick a type</option>
                  {blockTypes.map((type) => (
                    <option key={type.name} value={type.name}>
                      {type.name}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
            <label className="text-[10px] uppercase tracking-wide text-muted">
              Name
              <Input className="mt-0.5 h-7 w-40 text-xs" aria-label="Block name" value={newName} onChange={(event) => setNewName(event.target.value)} />
            </label>
            <label className="text-[10px] uppercase tracking-wide text-muted">
              Mode
              <Select
                className="mt-0.5 h-7 w-32 text-xs normal-case"
                aria-label="Block mode"
                value={newMode}
                onChange={(event) => setNewMode(event.target.value === "zero" ? "zero" : "shop")}
              >
                <option value="shop">Shop MISC</option>
                <option value="zero">No MISC</option>
              </Select>
            </label>
            <Button type="button" size="sm" className="h-7" variant="secondary" disabled={!newName.trim() || makeBlock.isPending} onClick={() => makeBlock.mutate()}>
              Create block
            </Button>
          </div>
        ) : null}
        {memberEdits ? (
          <div className="mt-2">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="h-7 min-w-[12rem] flex-1 text-xs"
                data-testid="member-search"
                value={q}
                placeholder="Find a sub-part"
                onChange={(event) => setQ(event.target.value)}
              />
              {blocks.length ? (
                <label className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-muted">
                  Block
                  <Select
                    className="h-7 w-40 text-xs normal-case"
                    data-testid="member-block"
                    aria-label="Block for the new sub-part"
                    value={addBlock == null ? "" : String(addBlock)}
                    onChange={(event) => setAddBlock(Number(event.target.value) || null)}
                  >
                    {blocks.filter((block) => !block.locked).map((block) => (
                      <option key={block.id} value={String(block.id)}>
                        {block.name}
                      </option>
                    ))}
                  </Select>
                </label>
              ) : null}
            </div>
            {q.trim().length >= 2 ? (
              <ul className="mt-1 max-h-40 overflow-auto rounded-sm border border-border">
                {(searchQ.data ?? []).filter((part) => part.id !== partId).map((part) => (
                  <li key={part.id}>
                    <button type="button" className="block w-full px-2 py-1 text-left text-xs hover:bg-raised" onClick={() => add(part)}>
                      <span className="break-all font-mono text-muted">{part.partNumber || "—"}</span> {part.description}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            className="h-7"
            variant={dirty ? "primary" : "secondary"}
            disabled={!memberEdits || !dirty || save.isPending}
            onClick={() => {
              if (rows.length === 0 && loaded !== "") {
                setConfirmClear(true);
                return;
              }
              save.mutate(false);
            }}
          >
            {save.isPending ? "Saving…" : "Save sub-parts"}
          </Button>
          {confirmClear ? (
            <span className="text-xs">
              Remove every sub-part? The item stays in the catalog.
              <button type="button" className="ml-2 text-danger" onClick={() => save.mutate(true)}>
                Confirm
              </button>
              <button type="button" className="ml-2 text-muted" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
            </span>
          ) : null}
          {error ? <p className="text-xs text-danger">{error}</p> : null}
        </div>
      </div>
      <ul className="min-h-0 flex-1 overflow-auto" data-testid="member-list">
        {rows.length > 0 && visible.length === 0 ? (
          <li className="px-2 py-3 text-xs text-muted">No parts match that search. Save keeps every line.</li>
        ) : null}
        {grouped.map((group) => (
          <li key={group.block?.id ?? "none"} className="border-b border-border">
            {group.block ? (
              <div className="flex flex-wrap items-center gap-2 bg-raised/40 px-2 py-1" data-testid="member-block-group">
                <p className="text-xs font-medium">
                  {group.block.name}
                  <span className="ml-1 text-[10px] font-normal uppercase tracking-wide text-muted">{modeLabel(group.block.mode)}</span>
                  {group.block.manual ? <span className="ml-1 text-[10px] uppercase tracking-wide text-muted">Manual</span> : null}
                  {group.block.locked ? (
                    <span className="ml-1 text-[10px] uppercase tracking-wide text-muted" data-testid="block-lock">
                      Locked
                    </span>
                  ) : null}
                </p>
                {canEditBlocks && !group.block.locked && renameId === group.block.id ? (
                  <>
                    <Input className="h-7 w-36 text-xs" aria-label={`Rename ${group.block.name}`} value={renameName} onChange={(event) => setRenameName(event.target.value)} />
                    <Button
                      type="button"
                      size="sm"
                      className="h-7"
                      variant="secondary"
                      disabled={!renameName.trim() || renameBlock.isPending}
                      onClick={() => renameBlock.mutate({ blockId: group.block!.id, name: renameName, mode: group.block!.mode === "rate" ? "rate" : group.block!.mode })}
                    >
                      Save name
                    </Button>
                    <button type="button" className="text-[10px] uppercase text-muted" onClick={() => setRenameId(null)}>
                      Cancel
                    </button>
                  </>
                ) : null}
                {canEditBlocks && !group.block.locked ? (
                  <>
                    <Select
                      className="h-7 w-32 text-xs normal-case"
                      aria-label={`Mode for ${group.block.name}`}
                      value={group.block.mode === "rate" ? "rate" : group.block.mode}
                      onChange={(event) => {
                        const mode = event.target.value === "zero" || event.target.value === "rate" ? event.target.value : "shop";
                        renameBlock.mutate({ blockId: group.block!.id, name: group.block!.name, mode });
                      }}
                    >
                      <option value="shop">Shop MISC</option>
                      <option value="zero">No MISC</option>
                      {group.block.mode === "rate" ? <option value="rate">Custom</option> : null}
                    </Select>
                    <button type="button" className="text-[10px] uppercase tracking-wide text-muted hover:text-fg" onClick={() => { setRenameId(group.block!.id); setRenameName(group.block!.name); }}>
                      Rename
                    </button>
                    <button
                      type="button"
                      className="text-[10px] uppercase tracking-wide text-muted hover:text-fg"
                      data-testid="block-lock-toggle"
                      onClick={() => lockBlock.mutate({ blockId: group.block!.id, locked: true })}
                    >
                      Lock
                    </button>
                  </>
                ) : null}
                {canEditBlocks && group.block.locked ? (
                  <button
                    type="button"
                    className="text-[10px] uppercase tracking-wide text-muted hover:text-fg"
                    data-testid="block-lock-toggle"
                    onClick={() => lockBlock.mutate({ blockId: group.block!.id, locked: false })}
                  >
                    Unlock
                  </button>
                ) : null}
                {canEditBlocks ? (
                  <button
                    type="button"
                    className="text-[10px] uppercase tracking-wide text-muted hover:text-fg"
                    data-testid="block-clone"
                    onClick={() => copyBlock.mutate(group.block!.id)}
                  >
                    Clone
                  </button>
                ) : null}
              </div>
            ) : null}
            <ul>
              {group.rows.map((row) => {
                const qty = Number(row.qty) || 0;
                const held = row.blockLocked || !memberEdits;
                return (
                  <li key={row.componentId} className="flex items-start gap-2 px-2 py-1 text-xs" data-testid="part-member">
                    <span className="min-w-0 flex-1">
                      <span className="break-all font-mono text-[11px] text-muted">{row.part.partNumber || "—"}</span>
                      {row.supplied ? <span className="ml-1 whitespace-nowrap text-[10px] uppercase tracking-wide text-muted" data-testid="supplied-badge">Supplied</span> : null}
                      {row.part.miscApplies ? <span className="ml-1 whitespace-nowrap text-[10px] uppercase tracking-wide text-muted" data-testid="member-misc">MISC</span> : null}
                      {row.manual ? <span className="ml-1 whitespace-nowrap text-[10px] uppercase tracking-wide text-muted" data-testid="member-manual">Manual</span> : null}
                      <span className="block break-words">{row.part.description}</span>
                    </span>
                    {memberEdits && !row.blockLocked ? (
                      <span className="flex shrink-0 flex-col">
                        <button type="button" className="text-[10px] text-muted" aria-label={`Move up ${row.part.partNumber || row.part.description}`} data-testid="member-up" onClick={() => move(row.componentId, -1)}>Up</button>
                        <button type="button" className="text-[10px] text-muted" aria-label={`Move down ${row.part.partNumber || row.part.description}`} data-testid="member-down" onClick={() => move(row.componentId, 1)}>Down</button>
                      </span>
                    ) : null}
                    <Input
                      aria-label={`Qty for ${row.part.partNumber || row.part.description}`}
                      className="h-7 w-16 shrink-0 text-xs"
                      inputMode="decimal"
                      value={row.qty}
                      disabled={held}
                      onChange={(event) =>
                        setRows(rows.map((item) => (item.componentId === row.componentId ? { ...item, qty: event.target.value } : item)))
                      }
                    />
                    <label className="flex shrink-0 items-center gap-1 text-[10px] uppercase tracking-wide text-muted">
                      <input
                        type="checkbox"
                        checked={row.supplied}
                        disabled={held}
                        aria-label={`Supplied ${row.part.partNumber || row.part.description}`}
                        onChange={(event) =>
                          setRows(rows.map((item) => (item.componentId === row.componentId ? { ...item, supplied: event.target.checked } : item)))
                        }
                      />
                      Supplied
                    </label>
                    <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums">{formatMoney(row.part.unitCost)}</span>
                    <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums">{row.supplied ? "—" : formatMoney(qty * row.part.unitCost)}</span>
                    {memberEdits && !row.blockLocked ? (
                      <button
                        type="button"
                        className="shrink-0 text-muted hover:text-danger"
                        aria-label={`Remove ${row.part.description}`}
                        onClick={() => setRows(rows.filter((item) => item.componentId !== row.componentId))}
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

function groupRows(rows: Draft[], blocks: readonly AssemblyBlockRef[]) {
  const byId = new Map<number | null, Draft[]>();
  for (const row of rows) {
    const list = byId.get(row.blockId) ?? [];
    list.push(row);
    byId.set(row.blockId, list);
  }
  for (const list of byId.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.componentId - b.componentId);
  const seen = new Set<number>();
  const groups: { block: AssemblyBlockRef | null; rows: Draft[] }[] = [];
  for (const block of blocks) {
    seen.add(block.id);
    groups.push({ block, rows: byId.get(block.id) ?? [] });
  }
  const loose = rows.filter((row) => row.blockId == null || !seen.has(row.blockId));
  if (loose.length || blocks.length === 0) {
    const unassigned = rows.filter((row) => row.blockId == null || !seen.has(row.blockId));
    if (unassigned.length) groups.push({ block: null, rows: unassigned });
  }
  return groups;
}

export function SubPartLines({ partId }: { partId: number }) {
  const detailQ = useQuery({
    queryKey: ["assembly", partId],
    queryFn: () => getAssembly({ data: { id: partId } }),
  });
  if (detailQ.isLoading) return <p className="px-6 py-1 text-xs text-muted">Loading sub-parts…</p>;
  const rows = detailQ.data?.components ?? [];
  if (!rows.length) return <p className="px-6 py-1 text-xs text-muted">No sub-parts.</p>;
  const total = memberExtendedCost(rows.filter((row) => !row.customerSupplied).map((row) => ({ qty: row.qty, unitCost: row.unitCost })));
  let lastBlock = "";
  return (
    <ul data-testid="sub-part-lines">
      {rows.map((row) => {
        const label = row.blockName?.trim() ?? "";
        const head = label !== lastBlock;
        lastBlock = label;
        return (
          <li key={row.id}>
            {head && label ? <p className="px-6 pt-1 text-[10px] uppercase tracking-wide text-muted">{label}</p> : null}
            <div className="grid grid-cols-[1.5rem_minmax(7rem,12rem)_minmax(0,1fr)_4rem_5rem_5rem] items-start gap-2 border-b border-border py-1 pl-6 text-xs">
              <span aria-hidden />
              <span className="min-w-0 break-all font-mono text-muted">
                {row.partNumber || "—"}
                {row.customerSupplied ? <span className="ml-1 whitespace-nowrap text-[10px] uppercase tracking-wide" data-testid="supplied-badge">Supplied</span> : null}
              </span>
              <span className="min-w-0 break-words">{row.description}</span>
              <span>{row.qty} {row.uom}</span>
              <span className="text-right font-mono tabular-nums">{formatMoney(row.unitCost)}</span>
              <span className="text-right font-mono tabular-nums">{row.customerSupplied ? "—" : formatMoney(row.qty * row.unitCost)}</span>
            </div>
          </li>
        );
      })}
      <li className="py-1 pl-6 text-xs text-muted" data-testid="member-rollup">{memberRollupLabel(total)}</li>
    </ul>
  );
}
