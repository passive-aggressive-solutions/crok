import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SubmittedRevisionError } from "@/components/submitted-revision-error";
import { Select } from "@/components/ui/input";
import { proposalDisplayEditable } from "@/lib/accepted-estimate-lock";
import { PROPOSAL_SHOW_LABEL, PROPOSAL_SHOWS, proposalShowOf, type ProposalShow } from "@/lib/estimate-sections-core";
import { patchJob } from "@/lib/jobs";
import type { Job } from "@/lib/types";

/** Print layout only. Shown in Revisions, which is where a revision is printed. */
export function ProposalShowControl({ job, onSaved }: { job: Job; onSaved: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const show = useMutation({
    mutationFn: (proposalShow: ProposalShow) => patchJob({ data: { ref: job.number, proposalShow } }),
    onSuccess: (next) => {
      setError(null);
      qc.setQueryData(["job", next.number], next);
      onSaved();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save the section"),
  });
  return (
    <div className="mt-3">
      <label className="flex flex-wrap items-center gap-2 text-xs text-muted">
        Print
        <Select
          aria-label="Proposal shows"
          title="Proposal shows"
          data-testid="proposal-show"
          className="h-8 w-auto"
          disabled={!proposalDisplayEditable(job.status, job.bidState) || show.isPending}
          value={proposalShowOf(job.proposalShow)}
          onChange={(event) => show.mutate(proposalShowOf(event.target.value))}
        >
          {PROPOSAL_SHOWS.map((mode) => (
            <option key={mode} value={mode}>{PROPOSAL_SHOW_LABEL[mode]}</option>
          ))}
        </Select>
      </label>
      <SubmittedRevisionError
        message={error}
        jobNumber={job.number}
        onRevised={(next) => {
          qc.setQueryData(["job", next.number], next);
          onSaved();
        }}
      />
    </div>
  );
}
