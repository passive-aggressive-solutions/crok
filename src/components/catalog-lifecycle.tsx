import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { StepConfirm } from "@/components/step-confirm";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { KEPT_SHOP_CATALOGS } from "@/lib/shop-catalog-core";
import { purgeShopCatalog, purgeUnusedShopCatalogs, retireShopCatalog, unretireShopCatalog } from "@/lib/shop-catalogs";

/**
 * Retire, unretire, and purge for one catalog. Purge stays closed until the
 * person says they are sure, then asks for the account password and the default sign-in method.
 */
export function CatalogLifecycle({
  name,
  retired,
  canManage,
}: {
  name: string;
  retired: boolean;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const [password, setPassword] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const [ask, setAsk] = useState<null | "retire" | "restore">(null);

  function refresh() {
    void qc.invalidateQueries({ queryKey: ["shop-catalogs"] });
    void qc.invalidateQueries({ queryKey: ["parts"] });
    void qc.invalidateQueries({ queryKey: ["import-catalogs"] });
    void qc.invalidateQueries({ queryKey: ["price-lists"] });
  }

  const retire = useMutation({
    mutationFn: (grantId: string) => retireShopCatalog({ data: { name, grantId } }),
    onSuccess: (row, grantId) => {
      const noted = majorCommitNote(grantId, row.proof, `${name} is retired. It can still be viewed.`);
      setNote(noted.text);
      setBad(!noted.ok);
      setAsk(null);
      refresh();
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "Could not retire that catalog.");
    },
  });
  const unretire = useMutation({
    mutationFn: (grantId: string) => unretireShopCatalog({ data: { name, grantId } }),
    onSuccess: (row, grantId) => {
      const noted = majorCommitNote(grantId, row.proof, `${name} is back in use.`);
      setNote(noted.text);
      setBad(!noted.ok);
      setAsk(null);
      refresh();
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "Could not bring that catalog back.");
    },
  });
  const purge = useMutation({
    mutationFn: () => purgeShopCatalog({ data: { name, password, grantId: grant ?? "", sure } }),
    onSuccess: (row) => {
      const noted = majorCommitNote(grant, row.proof, `Purged ${name}. ${row.parts} parts and ${row.lists} price lists removed.`);
      setPassword("");
      setGrant(null);
      setSure(false);
      setOpen(false);
      setBad(!noted.ok);
      setNote(noted.text);
      if (noted.ok) refresh();
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "Nothing was purged.");
    },
  });

  if (!canManage || !name) return null;
  const busy = retire.isPending || unretire.isPending || purge.isPending;

  return (
    <div className="flex shrink-0 flex-col gap-2" data-testid="catalog-lifecycle">
      <div className="flex flex-wrap items-center gap-2">
        {retired ? (
          <Button type="button" size="sm" variant="secondary" className="h-9" disabled={busy} onClick={() => setAsk("restore")}>
            {unretire.isPending ? "Bringing back…" : "Unretire"}
          </Button>
        ) : (
          <Button type="button" size="sm" variant="secondary" className="h-9" disabled={busy} onClick={() => setAsk("retire")}>
            {retire.isPending ? "Retiring…" : "Retire"}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-9"
          disabled={busy}
          onClick={() => {
            setOpen((value) => !value);
            setSure(false);
            setGrant(null);
            setNote(null);
          }}
        >
          {open ? "Close purge" : "Purge"}
        </Button>
        <p className="text-xs text-muted">
          {retired ? "View only. New parts and prices stay off." : "Retire keeps the list for lookup. Purge removes it."}
        </p>
      </div>
      {open ? (
        <form
          className="grid max-w-xl gap-2 rounded-lg border border-danger/40 bg-surface px-3 py-3"
          data-testid="catalog-purge"
          onSubmit={(event) => {
            event.preventDefault();
            if (!sure || busy) return;
            purge.mutate();
          }}
        >
          <p className="text-sm font-medium text-danger">Purge {name}</p>
          <p className="text-xs text-muted">
            This removes prices for {name}, and parts that belong only to it. Parts shared with another catalog stay. This does not run on its own.
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={sure}
              onChange={(event) => setSure(event.target.checked)}
            />
            <span>I am sure. Purge {name}.</span>
          </label>
          <PasswordInput
            id="catalog-purge-password"
            label="Account password"
            autoComplete="current-password"
            maxLength={256}
            value={password}
            onChange={setPassword}
            disabled={busy}
          />
          <MajorStepUp action="catalog.purge" scope={name} onGrant={setGrant} idPrefix="catalog-purge" />
          <div>
            <Button type="submit" variant="danger" disabled={busy || !sure || !password || grant === null}>
              {purge.isPending ? "Purging…" : "Purge catalog"}
            </Button>
          </div>
        </form>
      ) : null}
      {note ? (
        <p className={bad ? "text-xs text-danger" : "text-xs text-muted"} role="status">
          {note}
        </p>
      ) : null}
      {ask === "retire" ? (
        <StepConfirm
          title={`Retire ${name}?`}
          label="Confirm retire catalog"
          action="catalog.retire"
          scope={name.trim()}
          idPrefix="catalog-retire"
          busy={retire.isPending}
          confirmLabel="Retire"
          pendingLabel="Retiring…"
          onCancel={() => setAsk(null)}
          onConfirm={(grantId) => retire.mutate(grantId)}
        >
          <p className="text-xs text-muted">The list stays for lookup. New parts and prices stay off.</p>
        </StepConfirm>
      ) : null}
      {ask === "restore" ? (
        <StepConfirm
          title={`Bring ${name} back?`}
          label="Confirm restore catalog"
          action="catalog.restore"
          scope={name.trim()}
          idPrefix="catalog-restore"
          busy={unretire.isPending}
          confirmLabel="Unretire"
          pendingLabel="Bringing back…"
          onCancel={() => setAsk(null)}
          onConfirm={(grantId) => unretire.mutate(grantId)}
        >
          <p className="text-xs text-muted">The catalog can take new parts and prices again.</p>
        </StepConfirm>
      ) : null}
    </div>
  );
}

/**
 * One purge for every catalog that is not a keeper. Same confirm, password,
 * and default sign-in method as a single purge. The server decides the names.
 */
export function PurgeUnusedCatalogs({
  names,
  canManage,
}: {
  names: { name: string; retired: boolean }[];
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const [password, setPassword] = useState("");
  const [grant, setGrant] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const kept = KEPT_SHOP_CATALOGS.join(", ");

  function refresh() {
    void qc.invalidateQueries({ queryKey: ["shop-catalogs"] });
    void qc.invalidateQueries({ queryKey: ["parts"] });
    void qc.invalidateQueries({ queryKey: ["import-catalogs"] });
    void qc.invalidateQueries({ queryKey: ["price-lists"] });
  }

  const purge = useMutation({
    mutationFn: () => purgeUnusedShopCatalogs({ data: { password, grantId: grant ?? "", sure } }),
    onSuccess: (row) => {
      const business = row.names.length
        ? `Purged ${row.names.length} unused catalogs. ${row.parts} parts and ${row.lists} price lists removed.`
        : "Nothing unused was left to purge.";
      const noted = majorCommitNote(grant, row.proof, business);
      setPassword("");
      setGrant(null);
      setSure(false);
      setOpen(false);
      setBad(!noted.ok);
      setNote(noted.text);
      if (noted.ok) refresh();
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "Nothing was purged.");
    },
  });

  if (!canManage) return null;
  if (!names.length && !note) return null;

  return (
    <div className="flex shrink-0 flex-col gap-2" data-testid="purge-unused">
      {names.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-9"
            disabled={purge.isPending}
            onClick={() => {
              setOpen((value) => !value);
              setSure(false);
              setGrant(null);
              setNote(null);
            }}
          >
            {open ? "Close purge unused" : "Purge unused"}
          </Button>
          <p className="text-xs text-muted">
            {names.length} catalogs are not {kept}.
          </p>
        </div>
      ) : null}
      {open && names.length ? (
        <form
          className="grid max-w-xl gap-2 rounded-lg border border-danger/40 bg-surface px-3 py-3"
          data-testid="purge-unused-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!sure || purge.isPending) return;
            purge.mutate();
          }}
        >
          <p className="text-sm font-medium text-danger">Purge unused catalogs</p>
          <p className="text-xs text-muted">
            Keeps {kept}. This removes prices for the catalogs below, and parts that belong only to them. Parts shared with a kept catalog stay. Retired leftovers go too. This does not run on its own.
          </p>
          <ul className="max-h-24 overflow-auto rounded border border-border px-2 py-1 text-xs" data-testid="purge-unused-names">
            {names.map((row) => (
              <li key={row.name}>{row.retired ? `${row.name} (retired)` : row.name}</li>
            ))}
          </ul>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              checked={sure}
              onChange={(event) => setSure(event.target.checked)}
            />
            <span>I am sure. Purge these unused catalogs.</span>
          </label>
          <PasswordInput
            id="catalog-purge-unused-password"
            label="Account password"
            autoComplete="current-password"
            maxLength={256}
            value={password}
            onChange={setPassword}
            disabled={purge.isPending}
          />
          <MajorStepUp action="catalog.purge-unused" scope="unused" onGrant={setGrant} idPrefix="catalog-purge-unused" />
          <div>
            <Button type="submit" variant="danger" disabled={purge.isPending || !sure || !password || grant === null}>
              {purge.isPending ? "Purging…" : "Purge unused catalogs"}
            </Button>
          </div>
        </form>
      ) : null}
      {note ? (
        <p className={bad ? "text-xs text-danger" : "text-xs text-muted"} role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}
