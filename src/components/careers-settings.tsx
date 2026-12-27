import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { getCareersSettings, saveCareersSettings } from "@/lib/recruit-careers";

const KEY = ["recruit-careers"];

/** Recruit Admin: turn the public careers page on and name it. Only OPEN jobs are ever shown there. */
export function CareersSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => getCareersSettings(), retry: false });
  const [f, setF] = useState({ slug: "", companyName: "", website: "", enabled: false, showSample: false });
  useEffect(() => {
    if (q.data) setF({ slug: q.data.slug, companyName: q.data.companyName, website: q.data.website, enabled: q.data.enabled, showSample: q.data.showSample });
  }, [q.data]);
  const save = useMutation({ mutationFn: () => saveCareersSettings({ data: f }), onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }) });
  if (q.isLoading) return <p className="text-sm text-muted">Loading…</p>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  if (!q.data?.ready) return <p className="text-sm text-muted">The careers page turns on when this change reaches production.</p>;
  const link = f.slug ? `${q.data.publicUrl}/c/${f.slug}` : "";
  return (
    <form className="grid gap-3 rounded-xl border border-border bg-raised px-3 py-3" data-testid="careers-settings" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <p className="text-sm font-medium">Public careers page</p>
      <p className="text-xs text-muted">
        When on, every Open job is listed publicly with an apply form, and Google for Jobs can pick it up. Drafts and closed jobs never show.
        Pay shows only on jobs where you tick "Show pay". Applicants confirm by email before they reach your board.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Label>Company name applicants see<Input value={f.companyName} maxLength={120} onChange={(e) => setF({ ...f, companyName: e.target.value })} /></Label>
        <Label>Web name (in the link)<Input value={f.slug} maxLength={41} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} placeholder="acme-electric" /></Label>
        <Label>Company website (optional)<Input value={f.website} maxLength={200} onChange={(e) => setF({ ...f, website: e.target.value })} placeholder="https://" /></Label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Careers page is on
      </label>
      {q.data.sampleShop ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.showSample} onChange={(e) => setF({ ...f, showSample: e.target.checked })} /> List this sample company on the public job board
        </label>
      ) : null}
      {q.data.sampleShop ? (
        <p className="text-xs text-muted">Sample posts stay off the public board until this is on. A live company's jobs are not affected. Drafts and closed posts stay hidden either way.</p>
      ) : null}
      {link ? <p className="text-xs text-muted">Link: <span className="font-mono">{link}</span> (add <span className="font-mono">?src=linkedin</span> to a job link to track LinkedIn applicants)</p> : null}
      {save.error ? <p className="text-sm text-danger">{(save.error as Error).message}</p> : null}
      {save.isSuccess ? <p className="text-sm text-muted">Saved.</p> : null}
      <div><Button type="submit" size="sm" disabled={save.isPending}>Save</Button></div>
    </form>
  );
}
