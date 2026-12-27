import type { ReactNode } from "react";
import { priceAssemblyBlocks, type BlockMode } from "../lib/assembly-block-core.ts";
import {
  assemblyChildRows,
  type AssemblyMemberView,
} from "../lib/assembly-expand-core.ts";
import { MISC_FLAG_RANK_DENIED } from "../lib/misc-flag-core.ts";
import { formatMoney, formatPct, money } from "../lib/money.ts";

const BLOCK_NOTE = "Changes this block on every draft.";

export function AssemblyExpandButton({
  open,
  controls,
  label,
  onToggle,
}: {
  open: boolean;
  controls?: string;
  label: string;
  onToggle: () => void;
}) {
  // The open arrow is larger and heavier. The button stays 28px so the description does not move.
  return (
    <button
      type="button"
      className={
        open
          ? "relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-fg hover:text-fg"
          : "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted hover:text-fg"
      }
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-label={`${open ? "Hide" : "Show"} parts in ${label}`}
      data-testid="assembly-expand"
      onClick={onToggle}
    >
      {open ? <span className="absolute -inset-y-2 -inset-x-1" data-testid="assembly-expand-hit" aria-hidden /> : null}
      <span
        aria-hidden
        className={open ? "relative inline-block rotate-90 text-2xl font-bold leading-none" : "inline-block text-xs"}
        style={open ? { WebkitTextStroke: "0.6px currentColor" } : undefined}
      >
        ▸
      </span>
    </button>
  );
}

export function AssemblyChildRows({
  panelId,
  lineQty,
  unitCost,
  shopPct,
  members,
  canEdit,
  pending,
  onBlock,
  status,
}: {
  panelId: string;
  lineQty: number;
  unitCost: number;
  shopPct: number;
  members: readonly AssemblyMemberView[];
  canEdit: boolean;
  pending?: boolean;
  onBlock: (blockId: number, mode: BlockMode, pct: number | null) => void;
  status?: ReactNode;
}) {
  const rows = assemblyChildRows(lineQty, members);
  const priced = priceAssemblyBlocks({
    unitCost,
    qty: lineQty,
    shopPct,
    children: members.map((member) => ({
      qty: member.memberQty,
      unitCost: member.unitCost,
      supplied: member.supplied,
      miscApplies: member.miscApplies,
      blockKey: member.blockId == null ? null : String(member.blockId),
    })),
    blocks: members.flatMap((member) =>
      member.blockId == null || !member.blockMode
        ? []
        : [{ key: String(member.blockId), mode: member.blockMode, pct: member.blockPct ?? null }],
    ),
  });
  const blockMisc = new Map(priced.blocks.map((block) => [block.key, block]));
  const groups = new Map<string, { id: number | null; name: string; mode: BlockMode | null; pct: number | null; rows: typeof rows }>();
  for (const row of rows) {
    const member = members.find((item) => item.partId === row.partId);
    const id = member?.blockId ?? null;
    const key = id == null ? "none" : String(id);
    const group = groups.get(key) ?? {
      id,
      name: id == null ? "No block yet" : member?.blockName || "Block",
      mode: member?.blockMode ?? null,
      pct: member?.blockPct ?? null,
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  return (
    <div id={panelId} data-testid="assembly-children">
      <p className="text-xs text-fg" data-testid="assembly-misc-share">
        MISC {formatMoney(money(priced.misc))}
      </p>
      <p className="text-[10px] text-muted" data-testid="assembly-misc-note">
        {priced.resolved
          ? BLOCK_NOTE
          : "No block yet. These parts still follow the catalog flag until a block is assigned."}
      </p>
      {status}
      {rows.length === 0 ? <p className="mt-1 text-xs text-muted">No sub-parts on this assembly.</p> : (
        [...groups.values()].map((group) => {
          const amount = group.id == null ? (priced.resolved ? 0 : priced.misc) : (blockMisc.get(String(group.id))?.misc ?? 0);
          const rate = group.mode == null ? null : group.mode === "shop" ? shopPct : group.mode === "zero" ? 0 : group.pct ?? 0;
          return (
            <div key={group.id ?? "none"} className="mt-2" data-testid="assembly-block">
              <p className="text-xs">
                <span className="font-medium">{group.name}</span>
                {rate == null ? null : <span data-testid="assembly-block-rate"> · {formatPct(rate)} · {formatMoney(money(amount))}</span>}
                {group.id == null || group.mode == null ? null : (
                  <select
                    className="ml-2 h-7 rounded-sm border border-border bg-surface px-1 text-xs"
                    aria-label={`MISC for ${group.name}`}
                    data-testid="assembly-block-misc"
                    disabled={!canEdit || pending === true}
                    title={canEdit ? BLOCK_NOTE : MISC_FLAG_RANK_DENIED}
                    value={group.mode}
                    onChange={(event) => {
                      const mode = event.target.value === "zero" || event.target.value === "rate" ? event.target.value : "shop";
                      onBlock(group.id!, mode, mode === "rate" ? group.pct : null);
                    }}
                  >
                    <option value="shop">Shop rate</option>
                    <option value="zero">None</option>
                    <option value="rate">Custom</option>
                  </select>
                )}
              </p>
              <table className="mt-1 w-full text-xs">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wide text-muted">
                    <th className="px-1 py-1 text-left font-medium">Part</th>
                    <th className="px-1 py-1 text-left font-medium">Description</th>
                    <th className="px-1 py-1 text-right font-medium">Qty</th>
                    <th className="px-1 py-1 text-right font-medium">Unit cost</th>
                    <th className="px-1 py-1 text-right font-medium">Extended</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((row) => (
                    <tr key={row.partId} className="border-t border-border" data-testid="assembly-child">
                      <td className="px-1 py-1 font-mono text-muted">{row.partNumber}</td>
                      <td className="px-1 py-1">
                        {row.description}
                        {row.supplied ? (
                          <span className="ml-1 text-[10px] uppercase tracking-wide text-muted" data-testid="assembly-child-supplied">
                            Supplied
                          </span>
                        ) : null}
                      </td>
                      <td className="px-1 py-1 text-right font-mono tabular-nums" title={`${row.memberQty} on the assembly × ${row.lineQty} on the line`}>
                        {row.qtyLabel}
                      </td>
                      <td className="px-1 py-1 text-right font-mono tabular-nums">{formatMoney(row.unitCost)}</td>
                      <td className="px-1 py-1 text-right font-mono tabular-nums">{formatMoney(row.extended)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })
      )}
    </div>
  );
}
