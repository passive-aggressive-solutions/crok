import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SheetImport } from "@/components/sheet-import";
import { StepConfirm } from "@/components/step-confirm";
import { Button } from "@/components/ui/button";
import { canApprovePrices, myAccess } from "@/lib/access";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { priceSubmitScope } from "@/lib/import-step-scope";
import { formatEastern } from "@/lib/eastern";
import { cell, parseMoney, PRICE_FIELDS } from "@/lib/parse-sheet";
import {
  decidePriceList,
  listImportCatalogs,
  listPriceLists,
  previewPriceRows,
  submitPriceList,
} from "@/lib/price-lists";

export function PriceImport({ catalogs }: { catalogs: string[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState("");
  const [report, setReport] = useState<string | null>(null);
  const [stageAsk, setStageAsk] = useState<{
    filename: string;
    catalog: string;
    rows: {
      partNumber: string;
      description: string;
      uom: string;
      unitCost: number;
      listPrice: number;
      manufacturer: string;
      mfgPart: string;
      vendor: string;
      notes: string;
    }[];
    scope: string;
  } | null>(null);
  const [decideAsk, setDecideAsk] = useState<{ id: number; approve: boolean; catalog: string } | null>(null);
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000 });
  const catQ = useQuery({ queryKey: ["import-catalogs"], queryFn: () => listImportCatalogs() });
  const listsQ = useQuery({ queryKey: ["price-lists"], queryFn: () => listPriceLists() });
  const names = (catQ.data?.length ? catQ.data : catalogs).filter((n) => n && n !== "Assembly");
  const canApprove = canApprovePrices({
    role: accessQ.data?.role ?? "",
    isOwner: Boolean(accessQ.data?.isOwner),
    isDeveloper: Boolean(accessQ.data?.isDeveloper),
    isManager: accessQ.data?.isManager === true,
  });

  const preview = useMutation({
    mutationFn: async (payload: {
      filename: string;
      map: Record<string, number>;
      rows: string[][];
      catalog: string;
    }) => {
      const mapped = payload.rows.map((row) => {
        const cost = parseMoney(cell(row, payload.map.unitCost));
        const list = parseMoney(cell(row, payload.map.listPrice));
        return {
          partNumber: cell(row, payload.map.partNumber),
          description: cell(row, payload.map.description),
          uom: cell(row, payload.map.uom) || "ea",
          unitCost: cost ?? Number.NaN,
          listPrice: list ?? cost ?? 0,
          manufacturer: cell(row, payload.map.manufacturer),
          mfgPart: cell(row, payload.map.mfgPart),
          vendor: cell(row, payload.map.vendor),
          notes: cell(row, payload.map.notes),
        };
      });
      const check = await previewPriceRows({ data: { catalog: payload.catalog, rows: mapped } });
      if (!check.ok) {
        throw new Error(check.issues[0] || "The sheet is missing data or is not mapped.");
      }
      const scope = await priceSubmitScope({ catalog: payload.catalog, filename: payload.filename, rows: mapped });
      setStageAsk({ filename: payload.filename, catalog: payload.catalog, rows: mapped, scope });
      return check;
    },
    onError: (err) => setReport(err instanceof Error ? err.message : "Import failed"),
  });

  const stage = useMutation({
    mutationFn: (payload: { grantId: string } & NonNullable<typeof stageAsk>) =>
      submitPriceList({
        data: { catalog: payload.catalog, filename: payload.filename, rows: payload.rows, grantId: payload.grantId },
      }),
    onSuccess: (saved, payload) => {
      const noted = majorCommitNote(
        payload.grantId,
        saved.proof,
        `${payload.filename}: ${saved.updateCount} price updates, ${saved.insertCount} new parts. Waiting on a chief estimator or owner. Goes live at midnight Eastern after approval.`,
      );
      setReport(noted.text);
      void qc.invalidateQueries({ queryKey: ["price-lists"] });
    },
    onError: (err) => setReport(err instanceof Error ? err.message : "Import failed"),
  });

  const decide = useMutation({
    mutationFn: (p: { id: number; approve: boolean; grantId: string; catalog: string }) =>
      decidePriceList({ data: { id: p.id, approve: p.approve, grantId: p.grantId } }).then((row) => ({ ...row, ...p })),
    onSuccess: (row) => {
      qc.setQueryData(["price-lists"], row.lists);
      const noted = majorCommitNote(
        row.grantId,
        row.proof,
        row.approve ? `Approved the ${row.catalog} price list.` : `Rejected the ${row.catalog} price list.`,
      );
      setReport(noted.text);
    },
  });

  const lists = listsQ.data ?? [];

  return (
    <div className="shrink-0">
      <Button type="button" size="sm" variant="secondary" className="h-7" onClick={() => setOpen((v) => !v)}>
        {open ? "Close import" : "Import prices"}
      </Button>
      {open ? (
        <div className="mt-2 space-y-3">
          <SheetImport
            title="Temporary price list"
            fields={PRICE_FIELDS}
            catalogs={names}
            requireCatalog
            catalogValue={catalog}
            onCatalog={setCatalog}
            commitLabel="Stage this list"
            busy={preview.isPending || stage.isPending}
            onCommit={(p) => preview.mutate(p)}
          />
          {report ? <p className="text-xs text-muted">{report}</p> : null}
          {lists.length ? (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[36rem] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border bg-raised text-left text-[10px] uppercase tracking-wide text-muted">
                    <th className="px-2 py-1">File</th>
                    <th className="px-2 py-1">Catalog</th>
                    <th className="px-2 py-1">Rows</th>
                    <th className="px-2 py-1">Status</th>
                    <th className="px-2 py-1">Midnight</th>
                    <th className="px-2 py-1" />
                  </tr>
                </thead>
                <tbody>
                  {lists.map((l) => (
                    <tr key={l.id} className="border-b border-border">
                      <td className="px-2 py-1">{l.filename || "—"}</td>
                      <td className="px-2 py-1">{l.catalog}</td>
                      <td className="px-2 py-1">
                        {l.updateCount} upd · {l.insertCount} new
                      </td>
                      <td className="px-2 py-1">{l.status}</td>
                      <td className="px-2 py-1 text-muted">
                        {l.status === "applied" && l.appliedAt
                          ? `On catalog ${formatEastern(l.appliedAt)}`
                          : l.applyAfter
                            ? formatEastern(l.applyAfter)
                            : "—"}
                      </td>
                      <td className="px-2 py-1 text-right">
                        {canApprove && l.status === "pending" ? (
                          <span className="flex justify-end gap-1">
                            <Button
                              type="button"
                              size="sm"
                              className="h-7"
                              onClick={() => setDecideAsk({ id: l.id, approve: true, catalog: l.catalog })}
                            >
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7"
                              onClick={() => setDecideAsk({ id: l.id, approve: false, catalog: l.catalog })}
                            >
                              Reject
                            </Button>
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
      {stageAsk ? (
        <StepConfirm
          title={`Stage ${stageAsk.filename}?`}
          label="Confirm price list"
          action="pricelist.submit"
          scope={stageAsk.scope}
          idPrefix="pricelist-submit"
          busy={stage.isPending}
          confirmLabel="Stage this list"
          pendingLabel="Staging…"
          onCancel={() => setStageAsk(null)}
          onConfirm={(grantId) => {
            const pending = stageAsk;
            setStageAsk(null);
            stage.mutate({ ...pending, grantId });
          }}
        >
          <p className="text-xs text-muted">The sheet stays here until you confirm. Nothing is published until it is approved.</p>
        </StepConfirm>
      ) : null}
      {decideAsk ? (
        <StepConfirm
          title={decideAsk.approve ? `Approve the ${decideAsk.catalog} price list?` : `Reject the ${decideAsk.catalog} price list?`}
          label="Confirm price list decision"
          action="pricelist.decide"
          scope={String(decideAsk.id)}
          idPrefix="pricelist-decide"
          busy={decide.isPending}
          danger={!decideAsk.approve}
          confirmLabel={decideAsk.approve ? "Approve" : "Reject"}
          onCancel={() => setDecideAsk(null)}
          onConfirm={(grantId) => {
            const pending = decideAsk;
            setDecideAsk(null);
            decide.mutate({ ...pending, grantId });
          }}
        >
          <p className="text-xs text-muted">
            {decideAsk.approve ? "Approved prices go on the catalog at midnight Eastern." : "Rejected prices stay off the catalog."}
          </p>
        </StepConfirm>
      ) : null}
    </div>
  );
}
