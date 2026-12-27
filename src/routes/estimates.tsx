import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { EstimateFinder, useEstimateQuery } from "@/components/estimate-finder";
import { DensityToggle, useListDensity } from "@/components/list-density";
import { Select } from "@/components/ui/input";
import { JobList } from "@/components/job-list";
import { isEstimateSort, isProposalStatus, proposalListStatus, sortEstimates, type EstimateSort } from "@/lib/estimate-list-core";
import { listJobs, searchJobs } from "@/lib/jobs";
import { LAST_ESTIMATE_KEY, readStored } from "@/lib/legacy-keys";

export const Route = createFileRoute("/estimates")({ component: Estimates });

function Estimates() {
  const { q } = useEstimateQuery();
  const [active, setActive] = useState("");
  const [density, setDensity] = useListDensity("crok-estimate-density");
  const [sort, setSort] = useState<EstimateSort>("date-desc");
  useEffect(() => {
    try {
      const stored = readStored(localStorage, "crok-estimate-sort");
      if (stored && isEstimateSort(stored)) setSort(stored);
    } catch {
      /* ignore */
    }
  }, []);
  useAssistantPage({});
  useEffect(() => {
    setActive(readStored(sessionStorage, LAST_ESTIMATE_KEY) ?? "");
  }, []);
  const listQ = useQuery({
    queryKey: ["jobs", "estimate"],
    queryFn: () => listJobs({ data: { status: "estimate", limit: 2000 } }),
  });
  const searchQ = useQuery({
    queryKey: ["jobs-search", "estimate", q],
    queryFn: () => searchJobs({ data: { q, status: "estimate" } }),
    enabled: q.trim().length >= 1,
  });
  const proposals = (q.trim().length >= 1 ? (searchQ.data ?? []) : (listQ.data ?? [])).filter((row) =>
    isProposalStatus(row.status),
  );
  const jobs = sortEstimates(
    proposals.map((row) => ({
      row,
      status: proposalListStatus(row),
      createdAt: row.createdAt,
      year: row.year,
      number: row.number,
    })),
    sort,
  ).map((item) => item.row);

  return (
    <AppShell>
      <div className="mb-3 flex items-center gap-2" data-help="est-density">
        <span data-help="est-finder" className="min-w-0 flex-1">
          <EstimateFinder />
        </span>
        <Select
          aria-label="Sort estimates"
          data-help="est-sort"
          className="h-8 w-auto shrink-0 py-0 text-xs"
          value={sort}
          onChange={(e) => {
            const next = e.target.value;
            if (!isEstimateSort(next)) return;
            setSort(next);
            try {
              localStorage.setItem("crok-estimate-sort", next);
            } catch {
              /* ignore */
            }
          }}
        >
          <option value="date-desc">Date, newest</option>
          <option value="date-asc">Date, oldest</option>
          <option value="status">Status: won, lost, estimate</option>
        </Select>
        <DensityToggle value={density} onChange={setDensity} />
      </div>
      <div data-help="est-list">
      <JobList
        jobs={jobs}
        active={active}
        density={density}
        pending={q.trim().length >= 1 ? searchQ.isPending : listQ.isPending}
        empty={q.trim() ? "No match." : "No estimates yet. Use New estimate."}
        cloneEstimates
      />
      </div>
    </AppShell>
  );
}
