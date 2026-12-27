import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { labShareCreate, labShareList, labShareRevoke } from "@/lib/lab-sites";

const EXPIRY_CHOICES: { hours: number; label: string }[] = [
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days (default)" },
  { hours: 336, label: "14 days" },
  { hours: 720, label: "30 days" },
];

function stamp(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "never";
}

/**
 * Expiring read-only share links for the Northline v2 site. Owner only (this page is the owner's gallery, and the
 * server answers 403 to anyone else). The full link is shown once, when it is made; only its hash is stored.
 */
export function LabShareLinks() {
  const client = useQueryClient();
  const [label, setLabel] = useState("");
  const [hours, setHours] = useState(168);
  const [made, setMade] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const links = useQuery({ queryKey: ["lab-share-links"], queryFn: () => labShareList() });
  const create = useMutation({
    mutationFn: () => labShareCreate({ data: { label, hours } }),
    onSuccess: (res) => {
      setMade({ url: window.location.origin + res.path, expiresAt: res.expiresAt });
      setCopied(false);
      setLabel("");
      void client.invalidateQueries({ queryKey: ["lab-share-links"] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => labShareRevoke({ data: { id } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["lab-share-links"] }),
  });
  return (
    <section className="mt-6" data-testid="lab-share-links">
      <h2 className="text-base font-semibold">Share Northline v2 (read-only link)</h2>
      <p className="mb-2 mt-1 text-sm text-muted">
        Anyone with the link can open the Northline v2 pages and nothing else, with no sign-in. It stops working at the expiry or when you revoke it.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
          Who is it for (optional)
          <Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="Northline, Mitchell" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Expires after
          <Select value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} data-testid="lab-share-expiry">
            {EXPIRY_CHOICES.map((c) => (
              <option key={c.hours} value={c.hours}>
                {c.label}
              </option>
            ))}
          </Select>
        </label>
        <Button type="button" onClick={() => create.mutate()} disabled={create.isPending} data-testid="lab-share-create">
          Create link
        </Button>
      </div>
      {create.isError ? <p className="mt-2 text-sm text-danger">Could not create the link.</p> : null}
      {made ? (
        <div className="mt-3 rounded-md border border-border bg-raised p-3" data-testid="lab-share-made">
          <p className="text-sm font-medium">Copy it now. It is not shown again.</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-sm bg-bg px-2 py-1 text-xs">{made.url}</code>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void navigator.clipboard?.writeText(made.url).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="mt-1 text-xs text-muted">Expires {stamp(made.expiresAt)}.</p>
        </div>
      ) : null}
      <div className="mt-3 overflow-x-auto rounded-sm border border-border">
        <table className="w-full min-w-[40rem] text-left text-sm" data-testid="lab-share-table">
          <thead className="bg-raised text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">For</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Expires</th>
              <th className="px-3 py-2 font-medium">Opened</th>
              <th className="px-3 py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {(links.data ?? []).map((l) => (
              <tr key={l.id} className="border-t border-border align-top">
                <td className="px-3 py-2">{l.label || "(no name)"}</td>
                <td className="px-3 py-2">{l.status === "active" ? "Active" : l.status === "expired" ? "Expired" : "Revoked"}</td>
                <td className="px-3 py-2">{stamp(l.expiresAt)}</td>
                <td className="px-3 py-2">
                  {l.visits} {l.visits === 1 ? "time" : "times"}
                  {l.lastVisitAt ? `, last ${stamp(l.lastVisitAt)}` : ""}
                </td>
                <td className="px-3 py-2 text-right">
                  {l.status === "active" ? (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={revoke.isPending}
                      onClick={() => {
                        if (window.confirm("Revoke this link? It stops working right away.")) revoke.mutate(l.id);
                      }}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
            {links.isSuccess && links.data.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-3 text-muted">
                  No links yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}
