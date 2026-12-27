import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import {
  EMPLOYMENT_TYPES,
  REMOTE_KINDS,
  REMOTE_LABEL,
  US_STATES,
  stateName,
  type RemoteKind,
  EMPLOYMENT_TYPE_LABEL,
  RECRUIT_ROLE_LABEL,
  canCreateJob,
  canEditJob,
  canManageStages,
  canMoveStatus,
  type EmploymentType,
  type JobStatus,
  type RecruitJob,
  type RecruitStage,
  type StageKind,
} from "@/lib/recruit-core";
import { RecruitBoard } from "@/components/recruit-board";
import { CareersSettings } from "@/components/careers-settings";
import { SeekerResumeSwitch } from "@/components/seeker-resume-switch";
import { RecruitJobFeed } from "@/components/recruit-job-feed";
import { RecruitTalent } from "@/components/recruit-talent";
import { deleteRecruitJob, getRecruit, saveRecruitJob, saveRecruitStages, setRecruitJobStatus, type RecruitView } from "@/lib/recruit";

const KEY = ["recruit"];
const STATUS_LABEL: Record<JobStatus, string> = { draft: "Draft", open: "Open", closed: "Closed" };

function money(n: number | null) {
  return n == null ? "" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/** Recruit: internal job list, hiring stages and (phase 2) each job's candidate board, plus (phase 3) the public careers page settings. */
export function RecruitDesk() {
  const q = useQuery({ queryKey: KEY, queryFn: () => getRecruit(), retry: false });
  const [tab, setTab] = useState<"jobs" | "talent" | "stages" | "careers" | "feed">("jobs");
  const [boardJob, setBoardJob] = useState<number | null>(null);
  if (q.isLoading) return <p className="p-6 text-sm text-muted">Loading Recruit…</p>;
  if (q.error) return <p className="p-6 text-sm text-danger" data-testid="recruit-denied">{(q.error as Error).message}</p>;
  const v = q.data!;
  if (!v.ready) return <p className="p-6 text-sm text-muted">Recruit turns on when this change reaches production.</p>;
  return (
    <div className="mx-auto grid max-w-5xl gap-4 p-4" data-testid="recruit-desk">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Recruit</h1>
          <p className="text-xs text-muted">You are a {RECRUIT_ROLE_LABEL[v.role]}. Only Open jobs appear on the public careers page.</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant={tab === "jobs" ? "primary" : "secondary"} onClick={() => setTab("jobs")}>Jobs</Button>
          {v.role !== "interviewer" ? (
            <Button size="sm" variant={tab === "talent" ? "primary" : "secondary"} onClick={() => setTab("talent")}>Talent</Button>
          ) : null}
          {canManageStages(v.role) ? (
            <Button size="sm" variant={tab === "stages" ? "primary" : "secondary"} onClick={() => setTab("stages")}>Hiring stages</Button>
          ) : null}
          {canManageStages(v.role) ? (
            <Button size="sm" variant={tab === "careers" ? "primary" : "secondary"} onClick={() => setTab("careers")}>Careers page</Button>
          ) : null}
          {v.feedAdmin ? (
            <Button size="sm" variant={tab === "feed" ? "primary" : "secondary"} onClick={() => setTab("feed")}>Job feed</Button>
          ) : null}
        </div>
      </header>
      {tab === "jobs" && v.feedAdmin ? <SeekerResumeSwitch /> : null}
      {tab === "feed" && v.feedAdmin ? (
        <RecruitJobFeed />
      ) : tab === "talent" && v.role !== "interviewer" ? (
        <RecruitTalent />
      ) : tab === "careers" && canManageStages(v.role) ? (
        <CareersSettings />
      ) : tab === "stages" && canManageStages(v.role) ? (
        <StagesEditor stages={v.stages} />
      ) : boardJob ? (
        <RecruitBoard jobId={boardJob} onBack={() => setBoardJob(null)} />
      ) : (
        <Jobs v={v} onCandidates={setBoardJob} />
      )}
    </div>
  );
}

function Jobs({ v, onCandidates }: { v: RecruitView; onCandidates: (id: number) => void }) {
  const [editing, setEditing] = useState<RecruitJob | "new" | null>(null);
  const qc = useQueryClient();
  const status = useMutation({
    mutationFn: (d: { id: number; status: JobStatus }) => setRecruitJobStatus({ data: d }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteRecruitJob({ data: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const err = (status.error ?? del.error) as Error | null;
  return (
    <section className="grid gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted">Jobs ({v.jobs.length})</h2>
        {canCreateJob(v.role) && editing == null ? <Button size="sm" onClick={() => setEditing("new")}>New job</Button> : null}
      </div>
      {err ? <p className="text-sm text-danger">{err.message}</p> : null}
      {editing ? <JobForm v={v} job={editing === "new" ? null : editing} onDone={() => setEditing(null)} /> : null}
      {v.jobs.length === 0 ? (
        <p className="text-sm text-muted">
          {v.role === "interviewer" ? "No jobs are assigned to you yet." : "No jobs yet."}
        </p>
      ) : null}
      {v.jobs.map((j) => {
        const editable = canEditJob(v.role, v.employeeId, j);
        return (
          <article key={j.id} className="grid gap-1 rounded-xl border border-border bg-surface px-3 py-3" data-testid={`recruit-job-${j.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-medium">{j.title}</span>
                <span className="rounded-full border border-border px-2 text-[11px] uppercase tracking-wider text-muted">{STATUS_LABEL[j.status]}</span>
                {j.isDemo ? <span className="text-[11px] text-muted">demo</span> : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => onCandidates(j.id)} data-testid={`recruit-candidates-${j.id}`}>Candidates</Button>
              {editable ? (
                <div className="flex flex-wrap gap-2">
                  {(["open", "closed"] as JobStatus[])
                    .filter((s) => s !== j.status && canMoveStatus(j.status, s))
                    .map((s) => (
                      <Button key={s} size="sm" variant="secondary" disabled={status.isPending} onClick={() => status.mutate({ id: j.id, status: s })}>
                        {s === "open" ? (j.status === "closed" ? "Reopen" : "Open") : "Close"}
                      </Button>
                    ))}
                  <Button size="sm" variant="ghost" onClick={() => setEditing(j)}>Edit</Button>
                  {j.status === "draft" ? (
                    <Button size="sm" variant="danger" disabled={del.isPending} onClick={() => { if (confirm(`Delete the draft "${j.title}"?`)) del.mutate(j.id); }}>Delete</Button>
                  ) : null}
                </div>
              ) : null}
              </div>
            </div>
            <p className="text-xs text-muted">
              {[j.department, [j.location, stateName(j.state)].filter(Boolean).join(", "), j.remote !== "onsite" ? REMOTE_LABEL[j.remote] : "", EMPLOYMENT_TYPE_LABEL[j.employmentType], j.payMin != null || j.payMax != null ? `${money(j.payMin)}–${money(j.payMax)}` : "", j.ownerName ? `Hiring manager: ${j.ownerName}` : "No hiring manager", j.closesAt ? `Closes ${j.closesAt}` : ""]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {j.description ? <p className="whitespace-pre-wrap text-sm">{j.description}</p> : null}
          </article>
        );
      })}
    </section>
  );
}

function JobForm({ v, job, onDone }: { v: RecruitView; job: RecruitJob | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    title: job?.title ?? "",
    department: job?.department ?? "",
    location: job?.location ?? "",
    state: job?.state ?? "",
    remote: (job?.remote ?? "onsite") as RemoteKind,
    employmentType: (job?.employmentType ?? "full_time") as EmploymentType,
    payMin: job?.payMin?.toString() ?? "",
    payMax: job?.payMax?.toString() ?? "",
    showPay: job?.showPay ?? false,
    description: job?.description ?? "",
    closesAt: job?.closesAt ?? "",
    ownerEmployeeId: job?.ownerEmployeeId ?? null,
    interviewerIds: job?.interviewerIds ?? [],
  });
  const save = useMutation({
    mutationFn: () =>
      saveRecruitJob({
        data: {
          id: job?.id ?? null,
          ...f,
          payMin: f.payMin === "" ? null : Number(f.payMin),
          payMax: f.payMax === "" ? null : Number(f.payMax),
          closesAt: f.closesAt || null,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      onDone();
    },
  });
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((p) => ({ ...p, [k]: val }));
  return (
    <form
      className="grid gap-3 rounded-xl border border-border bg-raised px-3 py-3"
      data-testid="recruit-job-form"
      onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
    >
      <p className="text-sm font-medium">{job ? "Edit job" : "New job (starts as a draft)"}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Label>Title<Input value={f.title} onChange={(e) => set("title", e.target.value)} required maxLength={160} /></Label>
        <Label>Department<Input value={f.department} onChange={(e) => set("department", e.target.value)} /></Label>
        <Label>Location (city)<Input value={f.location} onChange={(e) => set("location", e.target.value)} /></Label>
        <Label>State
          <Select value={f.state} onChange={(e) => set("state", e.target.value)} data-testid="recruit-job-state">
            <option value="">Not set</option>
            {US_STATES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
          </Select>
        </Label>
        <Label>Work place
          <Select value={f.remote} onChange={(e) => set("remote", e.target.value as RemoteKind)} data-testid="recruit-job-remote">
            {REMOTE_KINDS.map((k) => <option key={k} value={k}>{REMOTE_LABEL[k]}</option>)}
          </Select>
        </Label>
        <Label>Type
          <Select value={f.employmentType} onChange={(e) => set("employmentType", e.target.value as EmploymentType)}>
            {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_TYPE_LABEL[t]}</option>)}
          </Select>
        </Label>
        <Label>Pay from<Input inputMode="decimal" value={f.payMin} onChange={(e) => set("payMin", e.target.value)} /></Label>
        <Label>Pay to<Input inputMode="decimal" value={f.payMax} onChange={(e) => set("payMax", e.target.value)} /></Label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={f.showPay} onChange={(e) => set("showPay", e.target.checked)} data-testid="recruit-show-pay" />
          Show pay on the public careers site
        </label>
        <Label>Closes on<Input type="date" value={f.closesAt} onChange={(e) => set("closesAt", e.target.value)} /></Label>
        {v.role === "admin" ? (
          <Label>Hiring manager
            <Select value={f.ownerEmployeeId ?? ""} onChange={(e) => set("ownerEmployeeId", e.target.value ? Number(e.target.value) : null)}>
              <option value="">None</option>
              {v.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Label>
        ) : null}
      </div>
      <Label>Description<Textarea rows={5} value={f.description} onChange={(e) => set("description", e.target.value)} /></Label>
      <fieldset className="grid gap-1">
        <legend className="text-xs text-muted">Interviewers (they only see the jobs they're on)</legend>
        <div className="flex flex-wrap gap-3">
          {v.people.map((p) => (
            <label key={p.id} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                checked={f.interviewerIds.includes(p.id)}
                onChange={(e) => set("interviewerIds", e.target.checked ? [...f.interviewerIds, p.id] : f.interviewerIds.filter((x) => x !== p.id))}
              />
              {p.name}
            </label>
          ))}
        </div>
      </fieldset>
      {save.error ? <p className="text-sm text-danger">{(save.error as Error).message}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

type Row = { id: number | null; name: string; kind: StageKind };

function StagesEditor({ stages }: { stages: RecruitStage[] }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<Row[]>(stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind })));
  const save = useMutation({
    mutationFn: () => saveRecruitStages({ data: { stages: rows } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const move = (i: number, d: number) =>
    setRows((r) => {
      const j = i + d;
      if (j < 0 || j >= r.length) return r;
      const n = [...r];
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  return (
    <section className="grid gap-2" data-testid="recruit-stages">
      <p className="text-xs text-muted">The steps every applicant moves through. Keep one Hired and one Rejected stage.</p>
      {rows.map((r, i) => (
        <div key={r.id ?? `new-${i}`} className="flex items-center gap-2">
          <Input value={r.name} maxLength={60} onChange={(e) => setRows((x) => x.map((y, k) => (k === i ? { ...y, name: e.target.value } : y)))} />
          <Select value={r.kind} onChange={(e) => setRows((x) => x.map((y, k) => (k === i ? { ...y, kind: e.target.value as StageKind } : y)))} className="w-36">
            <option value="active">Step</option>
            <option value="hired">Hired</option>
            <option value="rejected">Rejected</option>
          </Select>
          <Button type="button" size="sm" variant="ghost" aria-label="Move up" onClick={() => move(i, -1)}>↑</Button>
          <Button type="button" size="sm" variant="ghost" aria-label="Move down" onClick={() => move(i, 1)}>↓</Button>
          <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => setRows((x) => x.filter((_, k) => k !== i))}>×</Button>
        </div>
      ))}
      {save.error ? <p className="text-sm text-danger">{(save.error as Error).message}</p> : null}
      {save.isSuccess ? <p className="text-sm text-muted">Saved.</p> : null}
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => setRows((x) => [...x, { id: null, name: "", kind: "active" }])}>Add stage</Button>
        <Button type="button" size="sm" disabled={save.isPending} onClick={() => save.mutate()}>Save stages</Button>
      </div>
    </section>
  );
}
