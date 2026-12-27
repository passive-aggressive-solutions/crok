import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { preselectIndustry } from "@/lib/accept-estimate-core";
import { foldersForIndustry, listFieldIndustries } from "@/lib/field-jobs";
import { getIndustrySeeds } from "@/lib/industry-seeds";

/**
 * The industry question for Accept. Accept opens the job.
 * revision buttons open this, then call the shared accept function.
 */
export function WonIndustryForm({
  action,
  savedIndustry,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  action: "won" | "accept";
  savedIndustry?: string | null;
  pending: boolean;
  error: string | null;
  onConfirm: (industry: string) => void;
  onCancel: () => void;
}) {
  const industriesQ = useQuery({
    queryKey: ["field-industries"],
    queryFn: () => listFieldIndustries(),
  });
  const names = (industriesQ.data ?? []).map((row) => row.name);
  const [picked, setPicked] = useState<string | null>(null);
  const industry = picked ?? (names.length ? preselectIndustry(savedIndustry, names) : "");
  const seedsQ = useQuery({
    queryKey: ["industry-seeds", industry],
    queryFn: () => getIndustrySeeds({ data: { industry } }),
    enabled: !!industry,
    retry: false,
  });
  const folders = seedsQ.data?.customFolders
    ? seedsQ.data.folders
    : industry
      ? foldersForIndustry(industry)
      : [];

  return (
    <form
      className="mt-4 rounded-sm border border-border bg-bg p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!industry || pending) return;
        onConfirm(industry);
      }}
    >
      <p className="text-sm font-medium">{action === "won" ? "Won" : "Accept"} — which industry is this job?</p>
      <p className="mt-1 text-sm text-muted">
        A PO is in, so Accept opens the job. The folders come from this industry and stay.
      </p>
      <Select
        className="mt-3 max-w-xs"
        value={industry}
        onChange={(e) => setPicked(e.target.value)}
        aria-label="Industry"
      >
        <option value="">Pick an industry</option>
        {(industriesQ.data ?? []).map((row) => (
          <option key={row.id} value={row.name}>
            {row.name}
          </option>
        ))}
      </Select>
      {folders.length ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {folders.map((folder) => (
            <li key={folder.name} className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
              {folder.name}
              {folder.locked ? "" : " · extra"}
            </li>
          ))}
        </ul>
      ) : null}
      {seedsQ.data ? (
        <p className="mt-2 text-xs text-muted" data-testid="industry-seed-preview">
          Also adds {seedsQ.data.codes.length} standard cost code{seedsQ.data.codes.length === 1 ? "" : "s"}
          {seedsQ.data.docs.length ? ` and ${seedsQ.data.docs.length} starter document${seedsQ.data.docs.length === 1 ? "" : "s"}` : ""}.
        </p>
      ) : null}
      {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
      <div className="mt-3 flex gap-2">
        <Button type="submit" data-testid="confirm-won-accept" disabled={!industry || pending}>
          {pending ? "Opening…" : action === "won" ? "Won" : "Accept"}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
