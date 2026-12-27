import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { US_STATES } from "@/lib/recruit-core";
import { AVAILABILITY_LABEL, REMOTE_PREF_LABEL, type Availability, type RemotePref } from "@/lib/seeker/profile-core";
import {
  convertContactToCandidate,
  getContactThread,
  listMyContactRequests,
  listOpenJobsForContact,
  requestContact,
  sendContactMessage,
  type EmployerRequest,
  type ThreadView,
} from "@/lib/talent-contact";
import { getTalentAccess, searchTalent, setTalentGrant, viewTalent, type TalentProfile, type TalentResults } from "@/lib/talent";
import { CONTACT_LIMITS } from "@/lib/talent-contact-core";
import { TALENT_LIMITS, type TalentCard } from "@/lib/talent-core";

const KEY = ["recruit-talent-access"];
const REQ_KEY = ["recruit-talent-requests"];
const remoteLabel = (r: string) => REMOTE_PREF_LABEL[r as RemotePref] ?? r;
const availLabel = (a: string) => AVAILABILITY_LABEL[a as Availability] ?? a;

/** Recruit → Talent: search the careers resume bank. Anonymous cards; opening one is audited, limited and watermarked. */
export function RecruitTalent() {
  const q = useQuery({ queryKey: KEY, queryFn: () => getTalentAccess(), retry: false });
  if (q.isLoading) return <p className="text-sm text-muted">Loading…</p>;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  const a = q.data!;
  if (!a.ready) return <p className="text-sm text-muted">Talent search turns on when this change reaches production.</p>;
  return (
    <div className="grid gap-3" data-testid="recruit-talent">
      {a.allowed ? <Search /> : <p className="text-sm text-muted">You don't have talent search. A Recruit Admin can turn it on for you.</p>}
      {a.allowed ? <MyRequests /> : null}
      {a.admin ? <Grants managers={a.managers} /> : null}
    </div>
  );
}

function Search() {
  const [f, setF] = useState({ q: "", state: "", remote: "", minYears: 0, availability: "" });
  const [res, setRes] = useState<TalentResults | null>(null);
  const [open, setOpen] = useState<TalentProfile | null>(null);
  const run = useMutation({ mutationFn: (page: number) => searchTalent({ data: { ...f, page } }), onSuccess: setRes });
  const view = useMutation({ mutationFn: (ref: string) => viewTalent({ data: { ref } }), onSuccess: setOpen });
  if (open) return <Profile p={open} onBack={() => setOpen(null)} />;
  return (
    <section className="grid gap-3">
      <form
        className="grid gap-2 rounded-xl border border-border bg-raised px-3 py-3 sm:grid-cols-6"
        onSubmit={(e) => { e.preventDefault(); run.mutate(0); }}
      >
        <Label className="sm:col-span-2">Skills or keywords<Input value={f.q} maxLength={200} placeholder="journeyman electrician, OSHA 30" onChange={(e) => setF({ ...f, q: e.target.value })} /></Label>
        <Label>State<Select value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })}>
          <option value="">Any</option>{US_STATES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </Select></Label>
        <Label>Work style<Select value={f.remote} onChange={(e) => setF({ ...f, remote: e.target.value })}>
          <option value="">Any</option><option value="onsite">On site</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option>
        </Select></Label>
        <Label>Min years<Input type="number" min={0} max={60} value={f.minYears} onChange={(e) => setF({ ...f, minYears: Number(e.target.value) || 0 })} /></Label>
        <Label>Availability<Select value={f.availability} onChange={(e) => setF({ ...f, availability: e.target.value })}>
          <option value="">Any</option><option value="now">Available now</option><option value="open">Open to offers</option><option value="passive">Listening</option>
        </Select></Label>
        <div className="flex items-center gap-2 sm:col-span-6">
          <Button type="submit" size="sm" disabled={run.isPending}>Search</Button>
          <p className="text-xs text-muted">Searches and profile views are logged. Up to {TALENT_LIMITS.viewsPerHour} profiles an hour, {TALENT_LIMITS.viewsPerDay} a day. Contact requests: {CONTACT_LIMITS.requestsPerDay}/day.</p>
        </div>
      </form>
      {run.error ? <p className="text-sm text-danger">{(run.error as Error).message}</p> : null}
      {view.error ? <p className="text-sm text-danger">{(view.error as Error).message}</p> : null}
      {res ? (
        res.cards.length === 0 ? <p className="text-sm text-muted">No one matches yet.</p> : (
          <div className="grid gap-2 sm:grid-cols-2" data-testid="talent-results">
            {res.cards.map((c) => <Card key={c.ref} c={c} onOpen={() => view.mutate(c.ref)} busy={view.isPending && view.variables === c.ref} />)}
          </div>
        )
      ) : null}
      {res && (res.page > 0 || res.more) ? (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={res.page === 0 || run.isPending} onClick={() => run.mutate(res.page - 1)}>Previous</Button>
          <Button size="sm" variant="secondary" disabled={!res.more || run.isPending} onClick={() => run.mutate(res.page + 1)}>Next</Button>
        </div>
      ) : null}
    </section>
  );
}

function Card({ c, onOpen, busy }: { c: TalentCard; onOpen: () => void; busy: boolean }) {
  return (
    <article className="grid gap-1 rounded-xl border border-border bg-raised px-3 py-2 text-sm" data-testid="talent-card">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{c.label}</p>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onOpen}>{busy ? "Opening…" : "Open"}</Button>
      </div>
      {c.headline ? <p>{c.headline}</p> : null}
      <p className="text-xs text-muted">
        {[c.city, c.state].filter(Boolean).join(", ") || "Location not given"} · {remoteLabel(c.remote)} · {c.yearsExperience} yrs · {availLabel(c.availability)}
        {c.willingToRelocate ? " · Will relocate" : ""}
      </p>
      {c.skills.length ? <p className="text-xs">{c.skills.join(" · ")}</p> : null}
      {c.certs.length ? <p className="text-xs text-muted">Certs: {c.certs.join(", ")}</p> : null}
    </article>
  );
}

function Profile({ p, onBack }: { p: TalentProfile; onBack: () => void }) {
  return (
    <section className="relative grid gap-3 overflow-hidden rounded-xl border border-border bg-raised px-3 py-3 text-sm select-none" data-testid="talent-profile">
      <div aria-hidden className="pointer-events-none absolute inset-0 flex flex-wrap content-start gap-x-16 gap-y-20 p-6 opacity-[0.07] [transform:rotate(-18deg)]">
        {Array.from({ length: 24 }, (_, i) => <span key={i} className="whitespace-nowrap text-xs font-semibold">{p.watermark}</span>)}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">{p.card.label}</p>
        <Button size="sm" variant="secondary" onClick={onBack}>Back to results</Button>
      </div>
      <p className="rounded-md border border-border px-2 py-1 text-xs text-muted" data-testid="talent-watermark">{p.watermark}</p>
      <Card c={p.card} onOpen={() => {}} busy />
      {p.summary ? <div><p className="text-xs font-medium">Summary</p><p className="whitespace-pre-wrap">{p.summary}</p></div> : null}
      <div>
        <p className="text-xs font-medium">Resume (contact details removed)</p>
        {p.resume ? <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap font-sans text-xs">{p.resume}</pre> : <p className="text-xs text-muted">No resume uploaded.</p>}
      </div>
      <ContactForm refId={p.card.ref} headline={p.card.headline} />
    </section>
  );
}

function ContactForm({ refId, headline }: { refId: string; headline: string }) {
  const qc = useQueryClient();
  const jobs = useQuery({ queryKey: ["talent-open-jobs"], queryFn: () => listOpenJobsForContact(), retry: false });
  const [f, setF] = useState({
    roleTitle: headline.slice(0, 120),
    location: "",
    payMin: "",
    payMax: "",
    payPeriod: "year" as "year" | "hour",
    message: "",
    jobId: "" as string,
  });
  const send = useMutation({
    mutationFn: () =>
      requestContact({
        data: {
          ref: refId,
          roleTitle: f.roleTitle,
          location: f.location,
          payMin: Number(f.payMin),
          payMax: Number(f.payMax),
          payPeriod: f.payPeriod,
          message: f.message,
          jobId: f.jobId ? Number(f.jobId) : null,
        },
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: REQ_KEY }),
  });
  return (
    <div className="relative z-10 grid gap-2 rounded-lg border border-border bg-raised px-3 py-2 select-text" data-testid="talent-contact-form">
      <p className="text-xs font-medium">Request contact</p>
      <p className="text-xs text-muted">They get an email and an inbox item. Name and email stay private until they accept. Pay range is required.</p>
      <Label>Open job (optional)<Select value={f.jobId} onChange={(e) => {
        const id = e.target.value;
        const j = jobs.data?.find((x) => String(x.id) === id);
        setF({
          ...f,
          jobId: id,
          roleTitle: j?.title || f.roleTitle,
          location: j?.location || f.location,
          payMin: j?.payMin != null ? String(j.payMin) : f.payMin,
          payMax: j?.payMax != null ? String(j.payMax) : f.payMax,
        });
      }}>
        <option value="">Free-text role</option>
        {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
      </Select></Label>
      <Label>Role title<Input value={f.roleTitle} maxLength={120} required onChange={(e) => setF({ ...f, roleTitle: e.target.value })} /></Label>
      <Label>Location<Input value={f.location} maxLength={160} onChange={(e) => setF({ ...f, location: e.target.value })} /></Label>
      <div className="grid grid-cols-3 gap-2">
        <Label>Pay from<Input type="number" min={0} value={f.payMin} onChange={(e) => setF({ ...f, payMin: e.target.value })} /></Label>
        <Label>Pay to<Input type="number" min={0} value={f.payMax} onChange={(e) => setF({ ...f, payMax: e.target.value })} /></Label>
        <Label>Per<Select value={f.payPeriod} onChange={(e) => setF({ ...f, payPeriod: e.target.value as "year" | "hour" })}>
          <option value="year">Year</option><option value="hour">Hour</option>
        </Select></Label>
      </div>
      <Label>Message<textarea className="min-h-[80px] w-full rounded-md border border-border bg-raised px-2 py-1 text-sm" maxLength={4000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Label>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={send.isPending} onClick={() => send.mutate()}>{send.isPending ? "Sending…" : "Send request"}</Button>
        {send.isSuccess ? <p className="text-xs text-muted">Sent. They have 14 days to respond.</p> : null}
        {send.error ? <p className="text-xs text-danger">{(send.error as Error).message}</p> : null}
      </div>
    </div>
  );
}

function MyRequests() {
  const q = useQuery({ queryKey: REQ_KEY, queryFn: () => listMyContactRequests(), retry: false });
  const [thread, setThread] = useState<ThreadView | null>(null);
  if (q.isLoading) return null;
  if (q.error) return <p className="text-sm text-danger">{(q.error as Error).message}</p>;
  const rows = q.data ?? [];
  if (thread) return <ThreadPane t={thread} onBack={() => { setThread(null); void q.refetch(); }} />;
  if (!rows.length) return null;
  return (
    <details className="rounded-xl border border-border bg-raised px-3 py-2 text-sm" open data-testid="talent-requests">
      <summary className="cursor-pointer font-medium">Your contact requests ({rows.length})</summary>
      <div className="mt-2 grid gap-2">
        {rows.map((r) => <RequestRow key={r.id} r={r} onOpenThread={async (id) => setThread(await getContactThread({ data: { threadId: id } }))} />)}
      </div>
    </details>
  );
}

function RequestRow({ r, onOpenThread }: { r: EmployerRequest; onOpenThread: (id: number) => void }) {
  return (
    <article className="rounded-lg border border-border px-2 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{r.roleTitle} · {r.status}</p>
        <p className="text-muted">{r.payLabel}</p>
      </div>
      <p className="text-muted">{r.location || "Location not given"} · ref {r.ref}</p>
      {r.contactName || r.contactEmail ? <p>Contact: {[r.contactName, r.contactEmail].filter(Boolean).join(" · ")}</p> : null}
      {r.threadId ? <Button size="sm" variant="secondary" className="mt-1" onClick={() => onOpenThread(r.threadId!)}>Open conversation</Button> : null}
    </article>
  );
}

function ThreadPane({ t, onBack }: { t: ThreadView; onBack: () => void }) {
  const [body, setBody] = useState("");
  const [view, setView] = useState(t);
  const jobs = useQuery({ queryKey: ["talent-open-jobs"], queryFn: () => listOpenJobsForContact(), retry: false });
  const [jobId, setJobId] = useState("");
  const send = useMutation({
    mutationFn: () => sendContactMessage({ data: { threadId: view.threadId, body } }),
    onSuccess: async () => {
      setBody("");
      setView(await getContactThread({ data: { threadId: view.threadId } }));
    },
  });
  const convert = useMutation({
    mutationFn: () => convertContactToCandidate({ data: { threadId: view.threadId, jobId: jobId ? Number(jobId) : undefined } }),
    onSuccess: async () => setView(await getContactThread({ data: { threadId: view.threadId } })),
  });
  return (
    <section className="grid gap-2 rounded-xl border border-border bg-raised px-3 py-3 text-sm" data-testid="talent-thread">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{view.roleTitle}</p>
        <Button size="sm" variant="secondary" onClick={onBack}>Back</Button>
      </div>
      {view.contactName || view.contactEmail ? <p className="text-xs">Shared contact: {[view.contactName, view.contactEmail].filter(Boolean).join(" · ")}</p> : null}
      <div className="grid gap-2 max-h-[40vh] overflow-auto">
        {view.messages.map((m) => (
          <p key={m.id} className="rounded-md border border-border px-2 py-1 text-xs">
            <strong>{m.fromSide === "employer" ? "You" : "Candidate"}</strong>{" "}
            <span className="text-muted">{m.createdAt.slice(0, 16)}</span>
            <br />{m.body}
          </p>
        ))}
      </div>
      {view.status === "open" ? (
        <div className="grid gap-2">
          <textarea className="min-h-[60px] w-full rounded-md border border-border bg-raised px-2 py-1 text-sm" maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} />
          <Button size="sm" disabled={send.isPending || !body.trim()} onClick={() => send.mutate()}>Send</Button>
          {send.error ? <p className="text-xs text-danger">{(send.error as Error).message}</p> : null}
        </div>
      ) : null}
      {!view.candidateId && view.contactEmail ? (
        <div className="grid gap-2 border-t border-border pt-2">
          <p className="text-xs font-medium">Add to Recruit pipeline</p>
          <Label>Job<Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
            <option value="">Use job from request (if any)</option>
            {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
          </Select></Label>
          <Button size="sm" variant="secondary" disabled={convert.isPending} onClick={() => convert.mutate()}>
            {convert.isPending ? "Adding…" : "Convert to candidate"}
          </Button>
          {convert.isSuccess ? <p className="text-xs text-muted">Added to Recruit.</p> : null}
          {convert.error ? <p className="text-xs text-danger">{(convert.error as Error).message}</p> : null}
        </div>
      ) : view.candidateId ? <p className="text-xs text-muted">Already in Recruit (candidate #{view.candidateId}).</p> : null}
    </section>
  );
}

function Grants({ managers }: { managers: { id: number; name: string; granted: boolean }[] }) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (v: { employeeId: number; on: boolean }) => setTalentGrant({ data: v }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <details className="rounded-xl border border-border bg-raised px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Who can search talent</summary>
      <p className="mt-1 text-xs text-muted">Recruit Admins always can. Tick Hiring Managers who should. Interviewers never can.</p>
      <div className="mt-2 grid gap-1 sm:grid-cols-3">
        {managers.map((e) => (
          <label key={e.id} className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={e.granted} disabled={m.isPending} onChange={(ev) => m.mutate({ employeeId: e.id, on: ev.target.checked })} />
            {e.name}
          </label>
        ))}
      </div>
      {m.error ? <p className="text-xs text-danger">{(m.error as Error).message}</p> : null}
    </details>
  );
}
