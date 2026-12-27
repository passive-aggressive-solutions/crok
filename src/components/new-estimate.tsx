import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listClients } from "@/lib/clients";
import { listJobs } from "@/lib/jobs";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { Attachments } from "@/components/attachments";
import { LineItems } from "@/components/line-items";
import { PrintButton } from "@/components/print-button";
import { EstimateCostBlocks } from "@/components/estimate-cost-blocks";
import { EstimateMarkupCard } from "@/components/estimate-markup";
import { TotalsCard } from "@/components/totals-card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { createJob, patchJob } from "@/lib/jobs";
import { ESTIMATE_CREATE_REQUIRED } from "@/lib/estimate-due";
import {
  draftReady,
  draftsEqual,
  estimatePrintTarget,
  estimateSaveStatusText,
  rememberSavedEstimate,
  settleCreatedEstimate,
  type EstimateDraft,
} from "@/lib/new-estimate-flow";
import { TEXT_DEBOUNCE_MS, type SavePhase } from "@/lib/save-standard";
import type { Job } from "@/lib/types";
import { PHONE_TAPS } from "@/lib/tap";

function jobDraft(job: Job): EstimateDraft {
  return { name: job.name, client: job.client, description: job.description, bidDue: job.bidDue ?? "" };
}

function EstimateAutosaveStatus({ phase, onRetry }: { phase: SavePhase; onRetry: () => void }) {
  const label = estimateSaveStatusText(phase);
  if (!label) return null;
  if (phase === "error") {
    const retryAt = label.lastIndexOf("retry");
    return (
      <p className="mt-1 text-sm text-danger" role="alert" data-testid="estimate-save-status">
        {label.slice(0, retryAt)}
        <button type="button" className="underline underline-offset-2" onClick={onRetry}>
          {label.slice(retryAt)}
        </button>
      </p>
    );
  }
  return (
    <p
      className={`mt-1 text-sm ${phase === "saving" ? "text-muted" : "text-ok"}`}
      role="status"
      data-testid="estimate-save-status"
    >
      {label}
    </p>
  );
}

export function NewEstimateScreen() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const clientsQ = useQuery({ queryKey: ["clients"], queryFn: () => listClients(), retry: 1 });
  const clients = clientsQ.data ?? [];
  // Why the typed client is not a CRM pick. The text is always kept; this only explains it.
  const [clientNote, setClientNote] = useState<"" | "unknown" | "unreachable">("");
  const jobsQ = useQuery({ queryKey: ["estimate-names"], queryFn: () => listJobs({ data: { status: "all", limit: 200 } }) });
  const pastNames = [...new Set((jobsQ.data ?? []).map((row) => row.name).filter(Boolean))];
  const [description, setDescription] = useState("");
  const [bidDue, setBidDue] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<SavePhase>("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const [readyToOpen, setReadyToOpen] = useState(false);
  const [uploadEpoch, setUploadEpoch] = useState(0);
  const jobRef = useRef<Job | null>(null);
  const fieldsRef = useRef<EstimateDraft>({ name, client, description, bidDue });
  fieldsRef.current = { name, client, description, bidDue };
  const inflight = useRef<Promise<Job | null> | null>(null);
  const uploads = useRef(0);
  const redirected = useRef(false);
  const errorRef = useRef<string | null>(null);
  useAssistantPage({
    next: job || draftReady({ name, client, description, bidDue }) ? null : "name",
  });

  function fail(err: unknown) {
    const message = err instanceof Error && err.message ? err.message : "Save failed — retry";
    errorRef.current = message;
    setError(message);
    setPhase("error");
  }

  function arm(number: string) {
    const settled = settleCreatedEstimate(number);
    if (!settled.ok) {
      fail(new Error(settled.error));
      return;
    }
    setNotice(settled.confirmation);
    setPhase("saved");
    setError(null);
    errorRef.current = null;
    setReadyToOpen(true);
  }

  function adopt(next: Job) {
    jobRef.current = next;
    setJob(next);
    qc.setQueryData(["job", next.number], next);
  }

  async function patchExisting(current: Job, fields: EstimateDraft): Promise<Job | null> {
    if (draftsEqual(fields, jobDraft(current))) {
      arm(current.number);
      return current;
    }
    setPhase("saving");
    setError(null);
    try {
      const next = await patchJob({
        data: {
          ref: current.number,
          name: fields.name,
          client: fields.client,
          description: fields.description,
          bidDue: fields.bidDue || null,
        },
      });
      adopt(next);
      arm(next.number);
      return next;
    } catch (err) {
      fail(err);
      return null;
    }
  }

  async function persist(fields: EstimateDraft): Promise<Job | null> {
    const current = jobRef.current;
    if (current) return patchExisting(current, fields);
    if (inflight.current) return inflight.current;
    if (!draftReady(fields)) {
      fail(new Error(ESTIMATE_CREATE_REQUIRED));
      return null;
    }
    const run = (async (): Promise<Job | null> => {
      setPhase("saving");
      setError(null);
      let created: Job;
      try {
        created = await createJob({
          data: { name: fields.name, client: fields.client, description: fields.description, bidDue: fields.bidDue },
        });
      } catch (err) {
        fail(err);
        return null;
      }
      adopt(created);
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      void qc.invalidateQueries({ queryKey: ["desk-stats"] });
      const latest = fieldsRef.current;
      if (!draftsEqual(latest, fields)) {
        const patched = await patchExisting(created, latest);
        return patched ?? created;
      }
      arm(created.number);
      return created;
    })();
    inflight.current = run;
    try {
      return await run;
    } finally {
      if (inflight.current === run) inflight.current = null;
    }
  }

  const persistRef = useRef(persist);
  persistRef.current = persist;

  useEffect(() => {
    if (jobRef.current || !draftReady({ name, client, description, bidDue })) return;
    const t = window.setTimeout(() => {
      void persistRef.current(fieldsRef.current);
    }, TEXT_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [name, client, description, bidDue]);

  useEffect(() => {
    if (!job || readyToOpen) return;
    const current = jobRef.current;
    if (!current) return;
    if (draftsEqual({ name, client, description, bidDue }, jobDraft(current))) return;
    const t = window.setTimeout(() => {
      void persistRef.current(fieldsRef.current);
    }, TEXT_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [name, client, description, bidDue, job, readyToOpen]);

  useEffect(() => {
    if (!readyToOpen || !job || uploads.current > 0 || redirected.current) return;
    redirected.current = true;
    rememberSavedEstimate(job.number, sessionStorage);
    void navigate({ to: "/jobs/$ref", params: { ref: job.number }, replace: true });
  }, [readyToOpen, job, uploadEpoch, navigate]);

  function retry() {
    void persistRef.current(fieldsRef.current);
  }

  return (
    <AppShell>
      <div className={PHONE_TAPS}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm font-medium" data-help="est-number" data-numbered={job ? "true" : "false"}>
            <span className="tabular-nums">{job?.number ?? "Draft"}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{name.trim() || "New estimate"}</span>
            {client.trim() ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{client.trim()}</span>
              </>
            ) : null}
          </p>
          {notice ? (
            <p role="status" data-testid="estimate-saved" className="mt-1 text-sm font-medium text-ok">
              {notice}
            </p>
          ) : null}
          <EstimateAutosaveStatus phase={phase} onRetry={retry} />
          {phase === "error" && error && error !== "Save failed — retry" ? (
            <p className="mt-1 text-sm text-danger" role="alert" data-testid="estimate-save-error">
              {error}
            </p>
          ) : null}
        </div>
        {job?.number ? (
          <PrintButton
            variant="secondary"
            title="Print preview"
            testId="estimate-print"
            onClick={() => {
              const target = estimatePrintTarget(job.number);
              redirected.current = true;
              void navigate({ to: target.to, params: target.params });
            }}
          />
        ) : null}
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        Enter a name, a customer, and this estimate due date. The estimate saves itself,
        shows its number, then opens on the same Labor and Material tabs. Upload a file
        any time — you do not need a line first.
      </p>
      <div className="mt-6 grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2">
            <div data-help="est-name">
              <div className="min-w-0">
                <Label htmlFor="name">Name</Label>
                <Input
                  id="name"
                  list="name-list"
                  className="h-9 text-sm"
                  required
                  aria-required="true"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Name text"
                />
                <datalist id="name-list">
                  {pastNames.map((row) => <option key={row} value={row} />)}
                </datalist>
              </div>
            </div>
            <div data-help="est-client">
              <Label htmlFor="client">Client</Label>
              <Input
                id="client"
                list="client-list"
                required
                aria-required="true"
                value={client}
                onChange={(e) => setClient(e.target.value)}
                aria-describedby={clientNote ? "client-note" : undefined}
                aria-invalid={clientNote ? true : undefined}
                onBlur={() => {
                  const typed = client.trim();
                  if (!typed) {
                    setClientNote("");
                    return;
                  }
                  if (clientsQ.isError) {
                    setClientNote("unreachable");
                    return;
                  }
                  if (!clientsQ.data) return;
                  const hit = clients.find((row) => row.name.toLowerCase() === typed.toLowerCase() || row.number?.toLowerCase() === typed.toLowerCase() || `${row.number} ${row.name}`.toLowerCase() === typed.toLowerCase());
                  if (hit) {
                    setClient(`${hit.number} ${hit.name}`.trim());
                    setClientNote("");
                  } else {
                    // Keep what was typed (no silent data loss) and say why it is not a CRM client.
                    setClientNote("unknown");
                  }
                }}
                placeholder="Pick a client"
              />
              {clientNote === "unknown" ? (
                <p id="client-note" role="status" className="mt-1 text-xs text-warn" data-testid="client-note">
                  Not in CRM yet. Pick from the list or{" "}
                  <a className="underline underline-offset-2" href="https://crm.crok.us.com" target="_blank" rel="noopener">
                    add a new client
                  </a>
                  .
                </p>
              ) : clientNote === "unreachable" ? (
                <p id="client-note" role="status" className="mt-1 text-xs text-warn" data-testid="client-note">
                  Couldn't reach CRM. Your text is kept; pick the client when CRM is back.
                </p>
              ) : null}
              <datalist id="client-list">
                {clients.map((row) => (
                  <option key={row.id} value={row.number ? `${row.number} ${row.name}` : row.name} />
                ))}
              </datalist>
            </div>
            <div data-help="est-due">
              <Label htmlFor="estimate-due">This Estimate Due Date</Label>
              <Input
                id="estimate-due"
                type="date"
                required
                aria-required="true"
                data-testid="estimate-due"
                value={bidDue}
                onChange={(e) => setBidDue(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2" data-help="est-desc">
              <Label htmlFor="desc">Description</Label>
              <Textarea
                id="desc"
                className="text-sm"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Description text"
              />
            </div>
            <Attachments
              job={job}
              jobRef={job?.number}
              onNeedJob={async () => {
                uploads.current += 1;
                try {
                  const next = await persistRef.current(fieldsRef.current);
                  if (!next) throw new Error(errorRef.current || "Save failed — retry");
                  return next;
                } catch (err) {
                  uploads.current = Math.max(0, uploads.current - 1);
                  setUploadEpoch((n) => n + 1);
                  throw err;
                }
              }}
              onUploadSettled={() => {
                uploads.current = Math.max(0, uploads.current - 1);
                setUploadEpoch((n) => n + 1);
              }}
              onSaved={(next) => {
                adopt(next);
              }}
            />
          </div>
          {job ? (
            <LineItems
              job={job}
              locked={job.status === "won" || (job.status === "estimate" && job.bidState !== "draft" && job.bidState != null)}
              onSaved={(next) => {
                adopt(next);
              }}
            />
          ) : (
            <p className="rounded-xl border border-dashed border-border px-4 py-8 text-sm text-muted">
              Labor / Material tabs open after the estimate is numbered. Attach files once
              a name, a customer, and this estimate due date are filled — no tab line required.
            </p>
          )}
        </div>
        <div className="min-w-0 self-start lg:sticky lg:top-[calc(var(--app-header,0px)+1rem)]">
        {job ? (
          <>
            <TotalsCard job={job} />
            <EstimateMarkupCard
              job={job}
              locked={job.status === "won" || (job.status === "estimate" && job.bidState !== "draft" && job.bidState != null)}
              onSaved={(next) => adopt(next)}
            />
            <EstimateCostBlocks
              job={job}
              locked={job.status === "won" || (job.status === "estimate" && job.bidState !== "draft" && job.bidState != null)}
              onSaved={(next) => adopt(next)}
            />
          </>
        ) : (
          <aside className="rounded-xl border border-border bg-surface p-5" data-help="est-totals">
            <h2 className="font-display text-sm font-semibold uppercase tracking-wider text-muted">
              Cost
            </h2>
            <p className="mt-4 text-sm text-muted">Baseline appears after the estimate is numbered.</p>
          </aside>
        )}
        </div>
      </div>
      </div>
    </AppShell>
  );
}
