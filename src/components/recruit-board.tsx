import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FileUploadPick } from "@/components/file-upload-pick";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { fileToBase64 } from "@/lib/file-b64";
import { uploadMaxLabel } from "@/lib/upload-limit";
import { CandidateMail } from "@/components/recruit-candidate-mail";
import {
  CANDIDATE_SOURCES,
  RATING_LABEL,
  RECOMMENDATIONS,
  RECOMMENDATION_LABEL,
  RESUME_MAX_BYTES,
  SOURCE_LABEL,
  fileOpenBlock,
  type Recommendation,
} from "@/lib/recruit-ats-core";
import {
  addCandidate,
  addCandidateNote,
  getCandidate,
  getJobBoard,
  moveCandidate,
  openResume,
  saveScorecard,
  uploadResume,
  type CandidateView,
  type JobBoard,
} from "@/lib/recruit-ats";

const boardKey = (jobId: number) => ["recruit-board", jobId];
const candKey = (id: number) => ["recruit-candidate", id];

/** Recruit, phase 2: one job's candidates as a board of hiring stages. */
export function RecruitBoard({ jobId, onBack }: { jobId: number; onBack: () => void }) {
  const q = useQuery({ queryKey: boardKey(jobId), queryFn: () => getJobBoard({ data: { jobId } }), retry: false });
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  if (q.isLoading) return <p className="text-sm text-muted">Loading candidates…</p>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  const b = q.data!;
  return (
    <section className="grid gap-3" data-testid="recruit-board">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onBack}>← Jobs</Button>
          <h2 className="font-medium">{b.job.title}</h2>
          <span className="text-xs text-muted">{b.cards.length} candidate{b.cards.length === 1 ? "" : "s"}</span>
        </div>
        {b.canManage && !adding ? <Button size="sm" onClick={() => setAdding(true)}>Add candidate</Button> : null}
      </div>
      {adding ? <AddCandidate jobId={jobId} onDone={() => setAdding(false)} /> : null}
      {b.cards.length === 0 ? (
        <p className="text-sm text-muted">{b.role === "interviewer" ? "No candidates on this job yet." : "No candidates yet. Add one to start."}</p>
      ) : null}
      <div className="flex gap-3 overflow-x-auto pb-2">
        {b.stages.map((s) => {
          const cards = b.cards.filter((c) => c.stageId === s.id);
          return (
            <div key={s.id} className="grid min-w-[13rem] flex-1 content-start gap-2 rounded-xl border border-border bg-raised p-2" data-testid={`recruit-stage-${s.id}`}>
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{s.name} ({cards.length})</p>
              {cards.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setOpen(c.id)}
                  className={`grid gap-0.5 rounded-lg border bg-surface px-2 py-2 text-left text-sm ${open === c.id ? "border-primary" : "border-border"}`}
                  data-testid={`recruit-card-${c.id}`}
                >
                  <span className="font-medium">{c.name}</span>
                  <span className="text-[11px] text-muted">
                    {[SOURCE_LABEL[c.source as keyof typeof SOURCE_LABEL] ?? c.source, c.files ? `${c.files} file${c.files === 1 ? "" : "s"}` : "", c.scorecards ? `${c.scorecards} scorecard${c.scorecards === 1 ? "" : "s"}` : "", c.myScorecard === "draft" ? "your card: draft" : c.myScorecard === "submitted" ? "you scored" : "", c.isDemo ? "demo" : ""].filter(Boolean).join(" · ")}
                  </span>
                  {c.rejectedReason ? <span className="text-[11px] text-muted">Reason: {c.rejectedReason}</span> : null}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {open ? <CandidatePanel id={open} board={b} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function AddCandidate({ jobId, onDone }: { jobId: number; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: "", email: "", phone: "", source: "manual" as (typeof CANDIDATE_SOURCES)[number] });
  const save = useMutation({
    mutationFn: () => addCandidate({ data: { jobId, ...f } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: boardKey(jobId) }); onDone(); },
  });
  return (
    <form className="grid gap-3 rounded-xl border border-border bg-raised px-3 py-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }} data-testid="recruit-add-candidate">
      <div className="grid gap-3 sm:grid-cols-2">
        <Label>Name<Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={160} /></Label>
        <Label>Email<Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Label>
        <Label>Phone<Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={40} /></Label>
        <Label>Source
          <Select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value as typeof f.source })}>
            {CANDIDATE_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
          </Select>
        </Label>
      </div>
      {save.error ? <p className="text-sm text-danger">{(save.error as Error).message}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>Add</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function when(s: string) {
  const d = new Date(s.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

function CandidatePanel({ id, board, onClose }: { id: number; board: JobBoard; onClose: () => void }) {
  const q = useQuery({ queryKey: candKey(id), queryFn: () => getCandidate({ data: { id } }), retry: false });
  if (q.isLoading) return <p className="text-sm text-muted">Loading candidate…</p>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  const v = q.data!;
  return (
    <article className="grid gap-4 rounded-xl border border-border bg-surface px-4 py-4" data-testid="recruit-candidate">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">{v.name}</h3>
          <p className="text-xs text-muted">{[v.email, v.phone, SOURCE_LABEL[v.source as keyof typeof SOURCE_LABEL] ?? v.source].filter(Boolean).join(" · ")}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </header>
      {v.canManage ? <MoveStage v={v} board={board} /> : null}
      <Files v={v} />
      <Scorecards v={v} />
      <CandidateMailSection v={v} />
      {v.notes ? <Notes v={v} /> : null}
      {v.events ? (
        <section className="grid gap-1">
          <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted">Access log</h4>
          <ul className="grid gap-0.5 text-xs text-muted">
            {v.events.map((e) => <li key={e.id}>{when(e.createdAt)} · {e.actorName} {e.action.replace(/_/g, " ")}{e.detail ? ` (${e.detail})` : ""}</li>)}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

function CandidateMailSection({ v }: { v: CandidateView }) {
  const refresh = useRefresh(v);
  return <CandidateMail applicationId={v.id} onEvent={refresh} />;
}

function useRefresh(v: CandidateView) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: candKey(v.id) });
    void qc.invalidateQueries({ queryKey: boardKey(v.jobId) });
  };
}

function MoveStage({ v, board }: { v: CandidateView; board: JobBoard }) {
  const refresh = useRefresh(v);
  const [stageId, setStageId] = useState<number>(v.stageId ?? board.stages[0]?.id ?? 0);
  const [reason, setReason] = useState(v.rejectedReason);
  const target = board.stages.find((s) => s.id === stageId);
  const move = useMutation({ mutationFn: () => moveCandidate({ data: { id: v.id, stageId, reason } }), onSuccess: refresh });
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); move.mutate(); }}>
      <Label>Stage
        <Select value={stageId} onChange={(e) => setStageId(Number(e.target.value))} data-testid="recruit-move-stage">
          {board.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
      </Label>
      {target?.kind === "rejected" ? <Label>Reason<Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required /></Label> : null}
      <Button type="submit" size="sm" disabled={move.isPending || stageId === v.stageId}>Move</Button>
      {move.error ? <p className="text-sm text-danger">{(move.error as Error).message}</p> : null}
    </form>
  );
}

function Files({ v }: { v: CandidateView }) {
  const refresh = useRefresh(v);
  const [err, setErr] = useState<string | null>(null);
  const up = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > RESUME_MAX_BYTES) throw new Error(`Resumes can be ${uploadMaxLabel()} at most.`);
      return uploadResume({ data: { id: v.id, filename: file.name, base64: await fileToBase64(file) } });
    },
    onSuccess: refresh,
  });
  const open = async (fileId: number) => {
    setErr(null);
    try {
      const f = await openResume({ data: { fileId } });
      const bin = Uint8Array.from(atob(f.base64), (ch) => ch.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bin], { type: f.mime }));
      const a = document.createElement("a");
      a.href = url;
      a.download = f.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section className="grid gap-1">
      <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted">Resume</h4>
      {v.files.length === 0 ? <p className="text-sm text-muted">No resume yet.</p> : null}
      {v.files.map((f) => {
        const blocked = fileOpenBlock(f.scanStatus);
        return (
        <div key={f.id} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{f.filename}</span>
          <span className="text-[11px] text-muted">{Math.ceil(f.size / 1024)} KB · {f.scanStatus === "pending" ? "not virus-scanned yet" : f.scanStatus === "clean" ? "scanned clean" : f.scanStatus === "infected" ? "blocked: failed virus scan" : "scan error"}</span>
          {blocked ? <span className="text-[11px] text-danger">{blocked}</span> : <Button size="sm" variant="secondary" onClick={() => void open(f.id)}>Download</Button>}
        </div>
        );
      })}
      {v.canManage ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-xs text-muted">Add resume (PDF or .docx, {uploadMaxLabel()} max)</span>
          <FileUploadPick
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            pending={up.isPending}
            onPick={(files) => {
              const file = files[0];
              if (file) up.mutate(file);
            }}
          />
        </div>
      ) : null}
      {up.error ? <p className="text-sm text-danger">{(up.error as Error).message}</p> : null}
      {err ? <p className="text-sm text-danger">{err}</p> : null}
    </section>
  );
}

function Scorecards({ v }: { v: CandidateView }) {
  const refresh = useRefresh(v);
  const mine = v.myScorecard;
  const [f, setF] = useState({ rating: mine?.rating ?? null as number | null, recommendation: (mine?.recommendation ?? "") as Recommendation, notes: mine?.notes ?? "" });
  const save = useMutation({ mutationFn: (submit: boolean) => saveScorecard({ data: { id: v.id, ...f, submit } }), onSuccess: refresh });
  const others = v.scorecards.filter((s) => s.id !== mine?.id);
  return (
    <section className="grid gap-2" data-testid="recruit-scorecards">
      <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted">Scorecards</h4>
      {v.canScore ? (
        <div className="grid gap-2 rounded-lg border border-border bg-raised p-2">
          <p className="text-xs text-muted">Your scorecard{mine ? " (draft)" : ""}. Others' feedback stays hidden until you submit.</p>
          <div className="flex flex-wrap gap-3">
            <Label>Rating
              <Select value={f.rating ?? ""} onChange={(e) => setF({ ...f, rating: e.target.value ? Number(e.target.value) : null })}>
                <option value="">—</option>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} · {RATING_LABEL[n]}</option>)}
              </Select>
            </Label>
            <Label>Recommendation
              <Select value={f.recommendation} onChange={(e) => setF({ ...f, recommendation: e.target.value as Recommendation })}>
                {RECOMMENDATIONS.map((r) => <option key={r} value={r}>{RECOMMENDATION_LABEL[r]}</option>)}
              </Select>
            </Label>
          </div>
          <Textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="What stood out, good and bad" />
          {save.error ? <p className="text-sm text-danger">{(save.error as Error).message}</p> : null}
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={save.isPending} onClick={() => save.mutate(false)}>Save draft</Button>
            <Button size="sm" disabled={save.isPending} onClick={() => { if (confirm("Submit? You can't change it afterwards.")) save.mutate(true); }}>Submit</Button>
          </div>
        </div>
      ) : mine ? <Card s={mine} label="Your scorecard" /> : null}
      {others.map((s) => <Card key={s.id} s={s} label={s.authorName} />)}
      {v.hiddenScorecards > 0 ? <p className="text-xs text-muted">{v.hiddenScorecards} more scorecard{v.hiddenScorecards === 1 ? "" : "s"} will show once you submit yours.</p> : null}
      {!v.canScore && !mine && others.length === 0 && v.hiddenScorecards === 0 ? <p className="text-sm text-muted">No scorecards yet.</p> : null}
    </section>
  );
}

function Card({ s, label }: { s: CandidateView["scorecards"][number]; label: string }) {
  return (
    <div className="rounded-lg border border-border px-2 py-2 text-sm">
      <p className="font-medium">{label}</p>
      <p className="text-xs text-muted">{s.rating ? `${s.rating} · ${RATING_LABEL[s.rating]}` : "No rating"} · {RECOMMENDATION_LABEL[s.recommendation]}{s.submittedAt ? ` · submitted ${when(s.submittedAt)}` : " · draft"}</p>
      {s.notes ? <p className="whitespace-pre-wrap">{s.notes}</p> : null}
    </div>
  );
}

function Notes({ v }: { v: CandidateView }) {
  const refresh = useRefresh(v);
  const [body, setBody] = useState("");
  const add = useMutation({ mutationFn: () => addCandidateNote({ data: { id: v.id, body } }), onSuccess: () => { setBody(""); refresh(); } });
  return (
    <section className="grid gap-1">
      <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted">Notes (hiring team only)</h4>
      {v.canManage ? (
        <form className="grid gap-1" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a note" />
          <div><Button type="submit" size="sm" disabled={add.isPending || !body.trim()}>Add note</Button></div>
          {add.error ? <p className="text-sm text-danger">{(add.error as Error).message}</p> : null}
        </form>
      ) : null}
      {v.notes!.map((n) => <p key={n.id} className="text-sm"><span className="text-xs text-muted">{n.authorName} · {when(n.createdAt)}: </span>{n.body}</p>)}
    </section>
  );
}
