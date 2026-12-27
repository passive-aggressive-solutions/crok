import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { getSeekerResumeIntake, setSeekerResumeIntake } from "@/lib/seeker-resume";

const KEY = ["seeker-resume-intake"];

/** Recruit → Jobs. Owner and Admin only. The server refuses everyone else. */
export function SeekerResumeSwitch() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => getSeekerResumeIntake(), retry: false });
  const [accept, setAccept] = useState(false);
  useEffect(() => {
    if (q.data) setAccept(q.data.accept);
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => setSeekerResumeIntake({ data: { accept } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  if (q.isLoading) return <p className="text-sm text-muted">Loading resume setting…</p>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  return (
    <form
      className="grid gap-2 rounded-xl border border-border bg-raised px-3 py-3"
      data-testid="seeker-resume-switch"
      onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
    >
      <p className="text-sm font-medium">Accept job-seeker resumes</p>
      <p className="text-xs text-muted">
        Off by default, including on installs that already have seeker accounts. While this is off, job listings stay up and
        “Post your resume” shows as Coming soon. New signups, resume uploads, profile changes, and company apply forms that
        take a resume are refused. Someone who already has an account can still sign in, download their data, and delete it.
        Turn this on only after legal review and insurance, and only when virus scanning is running. Uploads are refused
        anyway when scanning is off. Changes are written to the change log. Only an owner or admin can change this.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={accept}
          data-testid="accept-seeker-resumes"
          onChange={(e) => setAccept(e.target.checked)}
        />
        Accept job-seeker resumes
      </label>
      <p className="text-xs text-muted">{accept ? "On. Public resume intake is open when virus scanning is running." : "Off. Public resume intake is closed."}</p>
      {save.error ? <p className="text-sm text-danger">{(save.error as Error).message}</p> : null}
      {save.isSuccess ? <p className="text-sm text-muted">Saved.</p> : null}
      <div><Button type="submit" size="sm" disabled={save.isPending}>Save</Button></div>
    </form>
  );
}
