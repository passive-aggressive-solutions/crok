import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FamilySamplesButton } from "@/components/family-samples";
import { StepUpButton } from "@/components/step-up-button";
import { Button } from "@/components/ui/button";
import { ContextMenu, menuPointFromButton, menuRowHandlers, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { addCompanyShop, listCompanyShops, renameCompanyShop, setActiveShop } from "@/lib/shop-switch";
import {
  cleanShopId,
  SHOP_ID_FORMAT,
  SHOP_ID_MAX,
  SHOP_NAME_MAX,
  shopIdIssue,
  shopNameIssue,
  type CompanyShopRow,
} from "@/lib/shop-switch-core";

type MenuState = { x: number; y: number; items: ContextMenuItem[] };

const disabledBtn = "disabled:opacity-100 border border-dashed border-border-strong text-muted";

/** Owner list of company rows. Add shop uses the existing step-up. Rename is name-only. */
export function CompanyShops() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["company-shops"], queryFn: () => listCompanyShops() });
  const [open, setOpen] = useState(false);
  const [editShop, setEditShop] = useState<CompanyShopRow | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [note, setNote] = useState("");
  const useShop = useMutation({
    mutationFn: (shopId: string) => setActiveShop({ data: { shopId } }),
    onSuccess: async () => {
      setNote("");
      await qc.invalidateQueries();
    },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not switch shops"),
  });
  const data = q.data;
  if (!data?.canManage) return null;
  function openMenu(point: MenuPoint, shop: CompanyShopRow) {
    const items: ContextMenuItem[] = [
      { id: "edit", label: "Edit", testId: "company-shop-edit", onSelect: () => setEditShop(shop) },
    ];
    if (shop.shopId && shop.shopId !== data?.currentShopId) {
      items.push({ id: "use", label: "Use this shop", testId: "company-shop-use", onSelect: () => useShop.mutate(shop.shopId) });
    }
    setMenu({ x: point.clientX, y: point.clientY, items });
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" data-testid="company-shops">
      <div className="flex w-fit items-center gap-2">
        <Button type="button" size="sm" variant="secondary" className="w-fit" data-testid="company-shop-add" onClick={() => setOpen(true)}>
          Add shop
        </Button>
        <FamilySamplesButton />
        {note ? <p className="text-xs text-danger">{note}</p> : null}
      </div>
      <div className="min-h-0 w-fit max-w-full flex-1 overflow-y-auto">
        {q.isPending ? <p className="text-xs text-muted">Loading shops…</p> : null}
        {q.isError ? <p className="text-xs text-danger">{(q.error as Error).message}</p> : null}
        {data.shops.length === 0 ? <p className="text-xs text-muted">No shops yet.</p> : null}
        {data.shops.length ? (
          <table className="w-fit max-w-full border-collapse text-left" data-testid="company-shops-table">
            <thead>
              <tr>
                <th scope="col" className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted">
                  Name
                </th>
                <th scope="col" className="px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted">
                  Shop id
                </th>
                <th scope="col" className="px-2 py-1">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.shops.map((shop) => {
                const isCurrent = Boolean(shop.shopId) && shop.shopId === data.currentShopId;
                return (
                  <tr
                    key={shop.id}
                    tabIndex={0}
                    data-testid={`company-shop-row-${shop.id}`}
                    className="h-9"
                    {...menuRowHandlers((point) => openMenu(point, shop))}
                  >
                    <td className="max-w-[16rem] truncate px-2 align-middle text-sm">{shop.name || "Untitled"}</td>
                    <td className="whitespace-nowrap px-2 align-middle font-mono text-xs tabular-nums text-muted">
                      {shop.shopId || "No shop id"}
                    </td>
                    <td className="px-2 align-middle">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="grid size-8 place-items-center rounded-sm text-muted hover:text-fg"
                          aria-label={`Shop menu for ${shop.name || shop.shopId}`}
                          onClick={(event) => openMenu(menuPointFromButton(event), shop)}
                        >
                          …
                        </button>
                        {isCurrent ? <span className="text-xs text-muted">Current</span> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </div>
      {open ? <AddShopDialog onClose={() => setOpen(false)} /> : null}
      {editShop ? <AddShopDialog shop={editShop} onClose={() => setEditShop(null)} /> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}

function AddShopDialog({ shop, onClose }: { shop?: CompanyShopRow; onClose: () => void }) {
  const qc = useQueryClient();
  const editing = shop != null;
  const [name, setName] = useState(shop?.name ?? "");
  const [shopId, setShopId] = useState(shop?.shopId ?? "");
  const [error, setError] = useState("");
  const nameIssue = name.trim() ? shopNameIssue(name) : "";
  const idIssue = !editing && shopId.trim() ? shopIdIssue(shopId) : "";
  const sameName = editing && name.trim().replace(/\s+/g, " ") === (shop?.name ?? "").trim().replace(/\s+/g, " ");
  const ready = editing
    ? shopNameIssue(name) === "" && !sameName
    : shopNameIssue(name) === "" && shopIdIssue(shopId) === "";
  const add = useMutation({
    mutationFn: (grantId: string) => addCompanyShop({ data: { name, shopId: cleanShopId(shopId), grantId } }),
    onSuccess: async (next) => {
      qc.setQueryData(["company-shops"], next);
      await qc.invalidateQueries({ queryKey: ["shop-switcher"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not add the shop"),
  });
  const rename = useMutation({
    mutationFn: () => renameCompanyShop({ data: { id: shop!.id, name } }),
    onSuccess: async (next) => {
      qc.setQueryData(["company-shops"], next);
      await qc.invalidateQueries({ queryKey: ["shop-switcher"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not rename the shop"),
  });
  const busy = add.isPending || rename.isPending;
  const idle = !ready && !busy;
  const title = editing ? "Edit shop" : "Add shop";
  const submitId = editing ? "edit-shop-submit" : "add-shop-submit";
  let actionLabel = "Add shop";
  if (editing) actionLabel = sameName ? "Save name (unchanged)" : "Save name";
  else if (idle) actionLabel = "Add shop (needs name and id)";
  if (editing && idle && shopNameIssue(name) !== "") actionLabel = "Save name (needs a name)";
  return (
    <Dialog label={title} onClose={onClose}>
      <form
        data-testid={editing ? "edit-shop-dialog" : "add-shop-dialog"}
        className="grid w-fit max-w-full gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready || busy) return;
          if (editing) {
            rename.mutate();
            return;
          }
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-testid=${submitId}]`)?.click();
        }}
      >
        <p className="text-sm font-medium">{title}</p>
        <div>
          <Label htmlFor="add-shop-name" className="mb-0 text-xs">
            Name
          </Label>
          <Input
            id="add-shop-name"
            className="mt-0.5 h-8 w-56 py-0 text-xs"
            value={name}
            placeholder="Second Company"
            maxLength={SHOP_NAME_MAX}
            disabled={busy}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {nameIssue ? <p className="text-xs text-danger">{nameIssue}</p> : null}
        <div>
          <Label htmlFor="add-shop-id" className="mb-0 text-xs">
            Shop id
          </Label>
          <Input
            id="add-shop-id"
            className="mt-0.5 h-8 w-28 py-0 text-xs"
            value={shop ? shop.shopId : shopId}
            placeholder="10001"
            maxLength={SHOP_ID_MAX}
            disabled={busy || editing}
            readOnly={editing}
            autoComplete="off"
            onChange={editing ? undefined : (event) => setShopId(event.target.value)}
          />
          <p className="mt-1 text-xs text-muted">
            {editing ? "The shop id cannot be changed here." : `${SHOP_ID_FORMAT} At most ${SHOP_ID_MAX} characters.`}
          </p>
        </div>
        {idIssue ? <p className="text-xs text-danger">{idIssue}</p> : null}
        {error ? (
          <p className="max-w-[18rem] text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          {editing ? (
            <Button type="submit" size="sm" disabled={!ready || busy} className={idle ? disabledBtn : undefined}>
              {actionLabel}
            </Button>
          ) : (
            <StepUpButton
              label={actionLabel}
              action="company.add-shop"
              scope={ready ? cleanShopId(shopId) : "shop"}
              idPrefix="add-shop"
              ready={ready}
              busy={busy}
              className={idle ? disabledBtn : undefined}
              onGranted={(grantId) => add.mutate(grantId)}
            />
          )}
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
