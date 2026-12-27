import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { clientLinkOffer, type CrmClientOption } from "@/lib/estimate-client-core";

/**
 * Searchable client picker. Options are CRM accounts for this estimate's shop.
 * Free text is shown until someone links it. Nothing here writes by itself.
 */
export function ClientCombobox({
  clients,
  canCreate,
  valueId,
  storedText,
  disabled,
  onSelect,
  onCreate,
}: {
  clients: CrmClientOption[];
  canCreate: boolean;
  valueId: string | null;
  storedText: string;
  disabled?: boolean;
  onSelect: (id: string | null) => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const listId = useId();
  const linked = clients.find((row) => row.id === valueId) ?? null;
  const shown = linked?.name || storedText;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(shown);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(shown);
  }, [shown]);

  useEffect(() => {
    function onDoc(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q ? clients.filter((row) => row.name.toLowerCase().includes(q)) : clients;
    return rows.slice(0, 40);
  }, [clients, query]);

  const offer = !valueId ? clientLinkOffer(storedText, clients) : { kind: "none" as const };
  const exact = clients.find((row) => row.name.toLowerCase() === query.trim().toLowerCase());

  async function create() {
    const name = newName.trim();
    if (!name) return;
    setError("");
    setCreating(true);
    try {
      await onCreate(name);
      setNewName("");
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that client");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div ref={box} className="relative min-w-0 w-full" data-testid="client-combobox">
      <Label htmlFor="job-client">Client</Label>
      <Input
        id="job-client"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        disabled={disabled}
        value={query}
        placeholder="Search CRM clients"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
      />
      {!valueId && storedText.trim() ? (
        <p className="mt-1 text-xs text-muted" data-testid="client-unlinked">
          Saved name: {storedText.trim()}. It stays until you link a CRM client.
        </p>
      ) : null}
      {offer.kind === "one" ? (
        <p className="mt-1 text-xs text-muted" data-testid="client-link-offer">
          CRM has {offer.account.name}.{" "}
          <button
            type="button"
            className="underline underline-offset-2"
            disabled={disabled}
            onClick={() => onSelect(offer.account.id)}
          >
            Link to this client
          </button>
        </p>
      ) : null}
      {offer.kind === "many" ? (
        <p className="mt-1 text-xs text-warn" data-testid="client-link-offer">
          More than one CRM client has this name. Pick one. Nothing is merged on its own.
        </p>
      ) : null}
      {open && !disabled ? (
        <div
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border border-border bg-surface shadow-sm"
        >
          {matches.length === 0 ? <p className="px-3 py-2 text-sm text-muted">No CRM client with that name.</p> : null}
          {matches.map((row) => (
            <button
              key={row.id}
              type="button"
              role="option"
              aria-selected={row.id === valueId}
              className="block w-full px-3 py-2 text-left text-sm hover:bg-raised"
              onClick={() => {
                onSelect(row.id);
                setQuery(row.name);
                setOpen(false);
              }}
            >
              {row.name}
            </button>
          ))}
          {canCreate && !exact ? (
            <div className="border-t border-border p-2">
              <p className="px-1 text-xs text-muted">New client</p>
              <div className="mt-1 flex gap-2">
                <Input
                  aria-label="New client name"
                  value={newName}
                  placeholder="Client name"
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void create();
                    }
                  }}
                />
                <Button type="button" size="sm" disabled={creating || !newName.trim()} onClick={() => void create()}>
                  {creating ? "Adding…" : "Add"}
                </Button>
              </div>
              {error ? <p className="mt-1 text-xs text-danger" role="alert">{error}</p> : null}
            </div>
          ) : null}
          {!canCreate ? (
            <p className="border-t border-border px-3 py-2 text-xs text-muted">
              Adding a client needs CRM edit access.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
