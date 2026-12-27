import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AppShell } from "@/components/app-shell";
import { JobList } from "@/components/job-list";
import { Input } from "@/components/ui/input";
import { listJobs, searchJobs } from "@/lib/jobs";
import { cn } from "@/lib/cn";

const FILTERS = [
  { id: "won,active", label: "Floor" },
  { id: "won", label: "Won" },
  { id: "active", label: "Active" },
  { id: "closed", label: "Closed" },
  { id: "estimate,won,active,closed", label: "All" },
] as const;

export const Route = createFileRoute("/jobs/")({ component: JobsPage });

function JobsPage() {
  const [filter, setFilter] = useState<string>("won,active");
  const [q, setQ] = useState("");
  const listQ = useQuery({
    queryKey: ["jobs", filter],
    queryFn: () => listJobs({ data: { status: filter } }),
  });
  const searchQ = useQuery({
    queryKey: ["jobs-search", q],
    queryFn: () => searchJobs({ data: { q } }),
    enabled: q.trim().length >= 2,
  });
  const wanted = filter.split(",");
  const jobs =
    q.trim().length >= 2
      ? (searchQ.data ?? []).filter((j) => wanted.includes(j.status))
      : (listQ.data ?? []);

  return (
    <AppShell>
      <h1 className="font-display text-3xl font-semibold tracking-tight">Jobs</h1>
      <p className="mt-1 text-sm text-muted">
        Won work only on the default view. Estimates wait in the other bay.
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={cn(
              "h-9 rounded-full border px-3 text-sm max-sm:h-10",
              filter === f.id
                ? "border-primary/40 bg-raised text-fg"
                : "border-border text-muted hover:text-fg",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="mt-4 max-w-md">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search number, name, client"
          aria-label="Search jobs"
        />
      </div>
      <div className="mt-4">
        <JobList
          jobs={jobs}
          pending={q.trim().length >= 2 ? searchQ.isPending : listQ.isPending}
          empty="Nothing on this clipboard yet."
        />
      </div>
    </AppShell>
  );
}
