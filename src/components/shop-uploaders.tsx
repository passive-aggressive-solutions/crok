import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listUploaders, setUploader } from "@/lib/groups";

export function ShopUploaders() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["uploaders"], queryFn: () => listUploaders() as Promise<{ people: { employeeId: number; name: string; email: string; on: boolean }[] }> });
  const set = useMutation({
    mutationFn: (p: { employeeId: number; on: boolean }) => setUploader({ data: p }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["uploaders"] }),
  });
  const people = q.data?.people ?? [];

  return (
    <section className="mt-8 rounded-xl border border-border bg-surface p-4">
      <h2 className="font-display text-xl font-semibold tracking-tight">Uploaders</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Who can send an encrypted drop. Owner and developer already can. This is a group, not a job role.
      </p>
      {q.isPending ? <p className="mt-3 text-sm text-muted">Loading…</p> : null}
      {q.error ? (
        <p className="mt-3 text-sm text-danger">
          {q.error instanceof Error ? q.error.message : "Could not load Uploaders"}
        </p>
      ) : null}
      <ul className="mt-4 divide-y divide-border">
        {people.map((p) => (
          <li key={p.employeeId} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{p.name}</p>
              <p className="truncate font-mono text-[11px] text-muted">{p.email}</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={p.on}
                disabled={set.isPending}
                onChange={(e) => set.mutate({ employeeId: p.employeeId, on: e.target.checked })}
              />
              Uploader
            </label>
          </li>
        ))}
      </ul>
      {people.length === 0 && !q.isPending ? (
        <p className="mt-3 text-sm text-muted">Add people first. Then tick Uploader.</p>
      ) : null}
      {set.error ? (
        <p className="mt-2 text-sm text-danger">
          {set.error instanceof Error ? set.error.message : "Could not save"}
        </p>
      ) : null}
    </section>
  );
}
