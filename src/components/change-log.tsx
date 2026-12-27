import { useQuery } from "@tanstack/react-query";
import { listChanges } from "@/lib/changelog";

function when(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

export function ChangeLog() {
  const q = useQuery({ queryKey: ["shop-changes"], queryFn: () => listChanges() });
  const rows = q.data ?? [];
  return (
    <div>
      <p className="max-w-3xl text-sm leading-6 text-muted">
        Estimates, lines, files, receipts, assemblies, people, time, terms, and settings.
        Sign-in is one line. Heartbeats and clicks are not. The same sentence is kept once every 10 minutes.
      </p>
      <ol className="mt-4 flex flex-col gap-2">
        {q.isPending ? <li className="text-sm text-muted">Reading the book…</li> : null}
        {rows.map((row) => (
          <li key={row.id} className="rounded-sm border border-border bg-surface px-3 py-2">
            <p className="text-sm leading-6">{row.sentence}</p>
            <p className="mt-1 text-[11px] uppercase tracking-wide text-muted">
              {row.kind} · {when(row.at)}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
