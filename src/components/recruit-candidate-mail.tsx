import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { MAIL_TEMPLATES, MAIL_TEMPLATE_LABEL, MAX_SLOTS, type MailTemplate } from "@/lib/recruit-mail-core";
import {
  cancelInterview,
  getCandidateMail,
  proposeInterview,
  recordInterview,
  sendCandidateEmail,
  type CandidateMailView,
} from "@/lib/recruit-mail";

const mailKey = (id: number) => ["recruit-candidate-mail", id];
const head = "text-[11px] font-medium uppercase tracking-wide text-muted";

/** Recruit, phase 4: email the candidate and schedule interviews (inside the candidate panel). */
export function CandidateMail({ applicationId, onEvent }: { applicationId: number; onEvent: () => void }) {
  const q = useQuery({ queryKey: mailKey(applicationId), queryFn: () => getCandidateMail({ data: { id: applicationId } }), retry: false });
  if (q.isLoading) return null;
  if (q.error) return <p className="text-xs text-muted">{(q.error as Error).message}</p>;
  const v = q.data!;
  return (
    <>
      <Interviews id={applicationId} v={v} onEvent={onEvent} />
      {v.canSend ? <Compose id={applicationId} v={v} onEvent={onEvent} /> : null}
      {v.canSend && v.messages.length ? (
        <section className="grid gap-1" data-testid="recruit-messages">
          <h4 className={head}>Emails</h4>
          <ul className="grid gap-1 text-xs">
            {v.messages.map((m) => (
              <li key={m.id}>
                <details>
                  <summary>{new Date(m.createdAt).toLocaleString()} · {m.sentBy || "CROK"} → {m.toEmail} · {m.subject}{m.status !== "sent" ? ` (${m.status})` : ""}</summary>
                  <pre className="whitespace-pre-wrap text-muted">{m.body}</pre>
                  {m.error ? <p className="text-danger">{m.error}</p> : null}
                </details>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function useDone(id: number, onEvent: () => void) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: mailKey(id) });
    onEvent();
  };
}

function Compose({ id, v, onEvent }: { id: number; v: CandidateMailView; onEvent: () => void }) {
  const done = useDone(id, onEvent);
  const [template, setTemplate] = useState<MailTemplate>("general");
  const [subject, setSubject] = useState(v.templates.general.subject);
  const [body, setBody] = useState(v.templates.general.body);
  const send = useMutation({ mutationFn: () => sendCandidateEmail({ data: { id, template, subject, body } }), onSuccess: done });
  const pick = (t: MailTemplate) => {
    setTemplate(t);
    setSubject(v.templates[t].subject);
    setBody(v.templates[t].body);
  };
  return (
    <form className="grid gap-2" data-testid="recruit-compose" onSubmit={(e) => { e.preventDefault(); if (confirm("Send this email to the candidate?")) send.mutate(); }}>
      <h4 className={head}>Email candidate</h4>
      {v.mailMode === "off" ? <p className="text-xs text-muted">Candidate email isn't set up yet. Ask your admin to add the mail settings.</p> : null}
      <Label>Template
        <Select value={template} onChange={(e) => pick(e.target.value as MailTemplate)}>
          {MAIL_TEMPLATES.map((t) => <option key={t} value={t}>{MAIL_TEMPLATE_LABEL[t]}</option>)}
        </Select>
      </Label>
      <Label>Subject<Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} required /></Label>
      <Label>Message<Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={7} maxLength={10000} required /></Label>
      <div><Button type="submit" size="sm" disabled={send.isPending || v.mailMode === "off"}>Send email</Button></div>
      {send.error ? <p className="text-sm text-danger">{(send.error as Error).message}</p> : null}
      {send.isSuccess ? <p className="text-sm text-muted">{send.data.status === "logged" ? "Logged (test mode, not really sent)." : send.data.status === "queued" ? "Queued. It will send shortly." : "Sent."}</p> : null}
    </form>
  );
}

function toIso(local: string): string {
  const d = new Date(local);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "";
}

function Interviews({ id, v, onEvent }: { id: number; v: CandidateMailView; onEvent: () => void }) {
  const done = useDone(id, onEvent);
  const [slots, setSlots] = useState<string[]>([""]);
  const [duration, setDuration] = useState(60);
  const [location, setLocation] = useState("");
  const [people, setPeople] = useState<number[]>([]);
  const input = () => ({ id, slots: slots.map(toIso).filter(Boolean), durationMin: duration, location, interviewerIds: people });
  const propose = useMutation({ mutationFn: () => proposeInterview({ data: input() }), onSuccess: () => { setSlots([""]); done(); } });
  const record = useMutation({ mutationFn: () => recordInterview({ data: input() }), onSuccess: () => { setSlots([""]); done(); } });
  const cancel = useMutation({ mutationFn: (interviewId: number) => cancelInterview({ data: { id, interviewId } }), onSuccess: done });
  const err = propose.error ?? record.error ?? cancel.error;
  const filled = slots.filter(Boolean).length;
  return (
    <section className="grid gap-2" data-testid="recruit-interviews">
      <h4 className={head}>Interviews</h4>
      {v.interviews.length === 0 ? <p className="text-xs text-muted">No interviews yet.</p> : (
        <ul className="grid gap-1 text-xs">
          {v.interviews.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-2">
              <span>
                {i.status === "scheduled" ? `Booked: ${i.startsLabel}` : i.status === "cancelled" ? `Cancelled${i.startsLabel ? `: ${i.startsLabel}` : ""}` : `Waiting for candidate to pick (${i.slots.map((s) => s.label).join("; ")})${i.pickOpen ? "" : " · link expired"}`}
                {` · ${i.durationMin} min`}{i.location ? ` · ${i.location}` : ""}
              </span>
              {v.canSend && i.status !== "cancelled" ? <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => { if (confirm("Cancel this interview? Anyone booked gets a cancellation.")) cancel.mutate(i.id); }}>Cancel</Button> : null}
            </li>
          ))}
        </ul>
      )}
      {v.canSend ? (
        <div className="grid gap-2">
          {slots.map((s, n) => (
            <Label key={n}>Time {n + 1}
              <Input type="datetime-local" value={s} onChange={(e) => setSlots(slots.map((x, k) => (k === n ? e.target.value : x)))} />
            </Label>
          ))}
          {slots.length < MAX_SLOTS ? <div><Button size="sm" variant="ghost" onClick={() => setSlots([...slots, ""])}>Add another time</Button></div> : null}
          <div className="flex flex-wrap gap-2">
            <Label>Minutes<Input type="number" min={15} max={480} step={15} value={duration} onChange={(e) => setDuration(Number(e.target.value))} /></Label>
            <Label>Where<Input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={300} placeholder="Office, phone or video link" /></Label>
          </div>
          {v.interviewers.length ? (
            <fieldset className="flex flex-wrap gap-3 text-xs">
              <legend className="text-xs text-muted">Interviewers to notify</legend>
              {v.interviewers.map((p) => (
                <label key={p.id} className="flex items-center gap-1">
                  <input type="checkbox" checked={people.includes(p.id)} onChange={(e) => setPeople(e.target.checked ? [...people, p.id] : people.filter((x) => x !== p.id))} />
                  {p.name}
                </label>
              ))}
            </fieldset>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={filled === 0 || propose.isPending} onClick={() => propose.mutate()}>Email times to candidate</Button>
            <Button size="sm" variant="ghost" disabled={filled !== 1 || record.isPending} onClick={() => record.mutate()}>Book this time now</Button>
          </div>
          <p className="text-xs text-muted">The candidate gets a link to pick one time. "Book this time now" is for a time you already agreed; everyone gets a calendar invite.</p>
        </div>
      ) : null}
      {err ? <p className="text-sm text-danger">{(err as Error).message}</p> : null}
    </section>
  );
}
