import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppShell } from "@/components/app-shell";
import { DetailSkeleton } from "@/components/skeleton";
import { useAssistantPage } from "@/components/assistant-panel";
import { Attachments } from "@/components/attachments";
import { BidPointsLauncher } from "@/components/bid-points-desk";
import { EstimateBuilder } from "@/components/estimate-builder";
import { EstimateDeskTabs } from "@/components/estimate-desk-tabs";
import { EstimateDetail } from "@/components/estimate-detail";
import { EstimateCostBlocks } from "@/components/estimate-cost-blocks";
import { EstimateMarkupCard } from "@/components/estimate-markup";
import { LineItems } from "@/components/line-items";
import { MaterialSlicerTab } from "@/components/material-slicer-tab";
import { PrintTerms } from "@/components/print-terms";
import { ClientCombobox } from "@/components/client-combobox";
import { TotalsCard } from "@/components/totals-card";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { listEmployees, listRoles } from "@/lib/access";
import { createEstimateClient, listEstimateClients } from "@/lib/estimate-client";
import { ScheduleRollup } from "@/components/schedule-board";
import { addChange, deleteChange, getJob, patchJob } from "@/lib/jobs";
import { showChangeOrders } from "@/lib/section-schedule-core";
import { formatMoney } from "@/lib/money";
import { takeSavedEstimateNotice } from "@/lib/new-estimate-flow";
import type { JobStatus } from "@/lib/sections";
import type { Job } from "@/lib/types";
import { closeMaterialSlicerTab, estimateDeskSearch, selectEstimateDeskTab, type EstimateDeskTab } from "@/lib/estimate-desk-tabs";
import { LAST_ESTIMATE_KEY } from "@/lib/legacy-keys";
import { TestBadge } from "@/components/test-badge";
import { BidLockNote } from "@/components/bid-lock-note";
import { SubmittedRevisionError } from "@/components/submitted-revision-error";
import { PUBLISHED_REVISION_LOCK, bidIsHeld as proposalHeld } from "@/lib/accepted-estimate-lock";

/** Submitted, accepted, or the won documentation copy. The page stays read-only in each case. */
function bidIsHeld(status: string | null | undefined, bidState?: string | null): boolean {
  return proposalHeld(status, bidState) || status === "won";
}
import { ContractReviewForm } from "@/components/contract-review-form";
import { RevisionsDialog, RevisionsHeaderButton } from "@/components/revisions-panel";
import { StickySaveBar } from "@/components/save/sticky-save-bar";

export const Route = createFileRoute("/jobs/$ref")({
  validateSearch: (search: Record<string, unknown>): { tab?: Exclude<EstimateDeskTab, "estimate"> } =>
    estimateDeskSearch(search.tab),
  component: JobPage,
});

function useDesktopSlot(id: string) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const pick = () => {
      const wide = window.matchMedia("(min-width: 768px)").matches;
      setSlot(wide ? document.getElementById(id) : null);
    };
    pick();
    const query = window.matchMedia("(min-width: 768px)");
    query.addEventListener("change", pick);
    return () => query.removeEventListener("change", pick);
  }, [id]);
  return slot;
}

function JobPage() {
  const { ref } = Route.useParams();
  const { tab: searchTab } = Route.useSearch();
  const tab: EstimateDeskTab = searchTab ?? "estimate";
  const navigate = Route.useNavigate();
  const tabsSlot = useDesktopSlot("estimate-tabs-host");
  const priorRef = useRef<EstimateDeskTab | null>(null);
  useEffect(() => {
    priorRef.current = null;
  }, [ref]);
  useEffect(() => {
    if (tab !== "material-slicer") priorRef.current = null;
  }, [tab]);
  function selectTab(id: EstimateDeskTab) {
    const next = selectEstimateDeskTab(
      { tab, prior: priorRef.current, open: tab === "material-slicer" },
      id,
    );
    if (next.tab === "material-slicer") priorRef.current = next.prior;
    void navigate({
      search: estimateDeskSearch(next.tab),
      replace: true,
    });
  }
  function closeMaterialSlicer() {
    if (tab !== "material-slicer") return;
    const next = closeMaterialSlicerTab({ tab, prior: priorRef.current, open: true });
    void navigate({
      search: estimateDeskSearch(next.tab),
      replace: true,
    });
  }
  const qc = useQueryClient();
  const jobQ = useQuery({
    queryKey: ["job", ref],
    queryFn: () => getJob({ data: { ref } }),
  });
  const job = jobQ.data;
  useAssistantPage({});

  useEffect(() => {
    if (job?.number) sessionStorage.setItem(LAST_ESTIMATE_KEY, job.number);
  }, [job?.number]);
  function invalidate() {
    void qc.invalidateQueries({ queryKey: ["job", ref] });
    void qc.invalidateQueries({ queryKey: ["jobs"] });
    void qc.invalidateQueries({ queryKey: ["desk-stats"] });
  }

  if (jobQ.isPending) {
    return (
      <AppShell>
        <DetailSkeleton label="Loading the estimate" />
      </AppShell>
    );
  }
  if (jobQ.isError || !job) {
    const msg = jobQ.error instanceof Error ? jobQ.error.message : "That number is not on this clipboard.";
    const missing = /not found|not on this clipboard/i.test(msg);
    return (
      <AppShell>
        <h1 className="font-display text-2xl font-semibold">{missing ? "Job not found" : "Could not open"}</h1>
        <p className="mt-2 text-sm text-muted">{msg}</p>
        <Link to="/estimates" className="mt-4 inline-block text-sm underline-offset-4 hover:underline">
          Back to estimates
        </Link>
      </AppShell>
    );
  }

  const tabs = <EstimateDeskTabs tab={tab} onTab={selectTab} compact={Boolean(tabsSlot)} />;

  return (
    <AppShell fill={tab === "builder"}>
      {tabsSlot ? createPortal(tabs, tabsSlot) : <div className="mb-3 min-w-0 max-w-full">{tabs}</div>}
      {tabsSlot ? (
        <div className="hidden print:block">
          <EstimateDeskTabs tab={tab} onTab={selectTab} testId="estimate-tabs-print" labelled={false} />
        </div>
      ) : null}
      <BidPointsLauncher jobNumber={job.number} />
      {tab === "review" ? (
        <div role="tabpanel" id="estimate-panel-review" aria-labelledby="estimate-tab-review">
          <ContractReviewForm job={job} />
        </div>
      ) : (
        <JobHeader
          key={`${job.number}-${job.status}`}
          job={job}
          tab={tab}
          onSaved={invalidate}
          onCloseMaterialSlicer={closeMaterialSlicer}
        />
      )}
    </AppShell>
  );
}

function useRevisionsSlot() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const pick = () => {
      const wide = window.matchMedia("(min-width: 768px)").matches;
      setSlot(wide ? document.getElementById("estimate-revisions-desktop") : null);
    };
    pick();
    const query = window.matchMedia("(min-width: 768px)");
    query.addEventListener("change", pick);
    return () => query.removeEventListener("change", pick);
  }, []);
  return slot;
}

function EstimateIdentity({
  job,
  savedNote,
  onClose,
}: {
  job: Job;
  savedNote: string | null;
  onClose: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold @min-[80rem]/topbar:flex-nowrap" data-testid="estimate-identity">
      <h1 className="flex min-w-0 max-w-full flex-1 basis-auto items-center gap-x-2 text-xs font-semibold">
        <span className="shrink-0 tabular-nums">{job.number}</span>
        <span aria-hidden="true">·</span>
        <span className="min-w-0 truncate" title={job.name || job.number}>{job.name || job.number}</span>
        <TestBadge on={job.isTest} />
        {job.client ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 truncate" title={job.client}>{job.client}</span>
          </>
        ) : null}
      </h1>
      <div className="flex min-w-0 shrink-0 flex-nowrap items-center gap-x-3 text-xs font-semibold" data-testid="estimate-identity-status">
      {savedNote ? (
        <span role="status" data-testid="estimate-saved" className="shrink-0 text-xs font-semibold text-ok">Saved</span>
      ) : null}
      <StatusBadge status={job.status} />
      {job.status === "won" ? (
        <span data-testid="won-locked-badge" className="inline-flex h-6 shrink-0 items-center rounded-full border border-border px-2 text-xs font-semibold text-muted">
          Won – locked
        </span>
      ) : null}
      {proposalHeld(job.status, job.bidState) ? (
        <BidLockNote bidState={job.bidState} className="min-w-0 truncate text-xs font-semibold text-muted" />
      ) : job.status === "estimate" ? (
        <p
          className="inline-flex h-6 shrink-0 items-center rounded-full border border-border px-2 text-[11px] font-medium uppercase tracking-wider text-muted"
          title="This draft can be edited. Publish a revision to submit it."
          data-testid="estimate-draft-note"
        >
          <span aria-hidden="true">Draft</span>
          <span className="sr-only">This draft can be edited. Publish a revision to submit it.</span>
        </p>
      ) : null}
      {job.estimateNumber && job.estimateNumber !== job.number ? (
        <p className="min-w-0 truncate text-xs font-semibold text-muted">
          <Link
            to="/jobs/$ref"
            params={{ ref: job.estimateNumber }}
            data-testid="from-estimate"
            className="underline-offset-4 hover:underline"
          >
            from estimate {job.estimateNumber}
          </Link>
        </p>
      ) : null}
      {job.revisedFrom ? <p className="min-w-0 truncate text-xs font-semibold text-muted">Revision of {job.revisedFrom}</p> : null}
      {job.status === "active" && (
        <Button size="sm" variant="secondary" onClick={onClose}>
          Close
        </Button>
      )}
      </div>
    </div>
  );
}

function JobHeader({
  job,
  onSaved,
  tab,
  onCloseMaterialSlicer,
}: {
  job: Job;
  onSaved: () => void;
  tab: EstimateDeskTab;
  onCloseMaterialSlicer: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(job.name);
  const [bidDue, setBidDue] = useState(job.bidDue ?? "");
  const [crmAccountId, setCrmAccountId] = useState<string | null>(job.crmAccountId ?? null);
  const clientsQ = useQuery({ queryKey: ["estimate-clients"], queryFn: () => listEstimateClients() });
  const [description, setDescription] = useState(job.description);
  const [pmOwner, setPmOwner] = useState(job.pmOwner);
  const peopleQ = useQuery({ queryKey: ["employees"], queryFn: () => listEmployees() });
  const rolesQ = useQuery({ queryKey: ["shop-roles"], queryFn: () => listRoles() });
  const projectManagers = (peopleQ.data ?? []).filter((person) => {
    const role = rolesQ.data?.find((row) => row.slug === person.role);
    const label = (role?.label || person.role).toLowerCase();
    return label.includes("project manager") || person.role === "project-manager";
  });
  const pmNames = projectManagers.map((person) => person.name);
  const [pmNotes, setPmNotes] = useState(job.pmNotes);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const [descOpen, setDescOpen] = useState(true);
  const createClient = useMutation({
    mutationFn: (clientName: string) => createEstimateClient({ data: { name: clientName } }),
    onSuccess: (row) => {
      setCrmAccountId(row.id);
      void qc.invalidateQueries({ queryKey: ["estimate-clients"] });
    },
  });
  const save = useMutation({
    mutationFn: () =>
      patchJob({
        data: {
          ref: job.number,
          name,
          crmAccountId,
          description,
          bidDue: bidDue || null,
          pmOwner,
          pmNotes,
          jobStart: job.jobStart,
          jobFinish: job.jobFinish,
        },
      }),
    onSuccess: onSaved,
  });
  const setStatus = useMutation({
    mutationFn: (status: JobStatus) => patchJob({ data: { ref: job.number, status } }),
    onSuccess: onSaved,
  });
  const dirty =
    name !== job.name ||
    bidDue !== (job.bidDue ?? "") ||
    crmAccountId !== (job.crmAccountId ?? null) ||
    description !== job.description ||
    pmOwner !== job.pmOwner ||
    pmNotes !== job.pmNotes;
  const saveError = save.isError ? (save.error instanceof Error ? save.error.message : "Could not save") : null;
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const closeRevisions = useCallback(() => setRevisionsOpen(false), []);
  const revisionsSlot = useRevisionsSlot();
  const [identityHost, setIdentityHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setIdentityHost(document.getElementById("estimate-identity-host"));
  }, []);
  useEffect(() => {
    setSavedNote(takeSavedEstimateNotice(job.number, sessionStorage));
  }, [job.number]);

  useEffect(() => {
    const el = descRef.current;
    if (!el || !descOpen || tab !== "job-info") return;
    el.style.height = "0px";
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    el.style.height = `${Math.max(line * 3 + pad, el.scrollHeight)}px`;
  }, [description, descOpen, tab]);
  const saved = (next: Job) => {
    qc.setQueryData(["job", next.number], next);
    onSaved();
  };
  const markupLocked = job.status !== "estimate" || (job.bidState != null && job.bidState !== "draft");
  const held = bidIsHeld(job.status, job.bidState);

  return (
    <>
    {bidIsHeld(job.status, job.bidState) ? null : (
      <StickySaveBar
        edge="inline"
        className="py-0"
        dirty={dirty}
        pending={save.isPending}
        saveLabel="Save"
        error={saveError === PUBLISHED_REVISION_LOCK ? null : saveError}
        extra={
          saveError === PUBLISHED_REVISION_LOCK ? (
            <SubmittedRevisionError
              message={saveError}
              jobNumber={job.number}
              onRevised={(next) => {
                qc.setQueryData(["job", next.number], next);
                onSaved();
              }}
              className="flex flex-wrap items-center gap-2 text-sm text-danger"
            />
          ) : null
        }
        onSave={() => save.mutate()}
        onDiscard={() => {
          setName(job.name);
          setBidDue(job.bidDue ?? "");
          setCrmAccountId(job.crmAccountId ?? null);
          setDescription(job.description);
          setPmOwner(job.pmOwner);
          setPmNotes(job.pmNotes);
        }}
      />
    )}
    <RevisionsDialog job={job} open={revisionsOpen} onClose={closeRevisions} onSaved={onSaved} />
    <header className="space-y-2">
      {revisionsSlot
        ? createPortal(
            <RevisionsHeaderButton open={revisionsOpen} onOpen={() => setRevisionsOpen(true)} />,
            revisionsSlot,
          )
        : (
            <RevisionsHeaderButton open={revisionsOpen} onOpen={() => setRevisionsOpen(true)} />
          )}
      {identityHost ? createPortal(
        <EstimateIdentity job={job} savedNote={savedNote} onClose={() => setStatus.mutate("closed")} />,
        identityHost,
      ) : (
        <EstimateIdentity job={job} savedNote={savedNote} onClose={() => setStatus.mutate("closed")} />
      )}
    </header>
    <div className={tab === "builder" ? "flex min-h-0 min-w-0 flex-1 flex-col" : "min-w-0"} data-testid="estimate-desk-panels">
      <div role="tabpanel" id="estimate-panel-estimate" aria-labelledby="estimate-tab-estimate" hidden={tab !== "estimate"} className="min-w-0 space-y-4">
        <section className="rounded-xl border border-border bg-surface p-3" data-testid="line-items-desk">
          <h2 className="text-sm font-semibold">Line items</h2>
          <LineItems job={job} locked={held} onSaved={saved} pane="lines" />
          <EstimateDetail job={job} />
        </section>
        {showChangeOrders(job.status) ? <Changes job={job} onSaved={onSaved} /> : null}
        <PrintTerms termsId={job.termsId} />
      </div>
      <div role="tabpanel" id="estimate-panel-job-info" aria-labelledby="estimate-tab-job-info" hidden={tab !== "job-info"}>
      <section data-help="desk-header" className="rounded-xl border border-border bg-surface">
      <fieldset id="estimate-details" disabled={bidIsHeld(job.status, job.bidState)} className="min-w-0 w-full disabled:opacity-70">
        <div className="grid w-full min-w-0 grid-cols-1 gap-2 p-3 sm:grid-cols-2" data-testid="job-info-fields">
        <div className="min-w-0" data-testid="job-info-name">
          <Label htmlFor="job-name">Estimate name</Label>
          <Input id="job-name" value={name} disabled={bidIsHeld(job.status, job.bidState)} onChange={(e) => setName(e.target.value)} />
        </div>
        <ClientCombobox
          clients={clientsQ.data?.clients ?? []}
          canCreate={clientsQ.data?.canCreate === true}
          valueId={crmAccountId}
          storedText={job.clientText ?? job.client}
          disabled={bidIsHeld(job.status, job.bidState)}
          onSelect={setCrmAccountId}
          onCreate={async (clientName) => {
            await createClient.mutateAsync(clientName);
          }}
        />
        <div className="min-w-0" data-testid="job-info-due">
          <Label htmlFor="estimate-due">This Estimate Due Date</Label>
          <Input
            id="estimate-due"
            type="date"
            value={bidDue}
            disabled={bidIsHeld(job.status, job.bidState)}
            onChange={(e) => setBidDue(e.target.value)}
          />
        </div>
        <div className="sm:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="job-desc">Description</Label>
            <button
              type="button"
              className="inline-flex size-7 items-center justify-center rounded-sm border border-border text-muted hover:text-fg"
              aria-label={descOpen ? "Roll up description" : "Show description"}
              title={descOpen ? "Roll up" : "Show description"}
              onClick={() => setDescOpen((open) => !open)}
            >
              <Plus className={descOpen ? "size-3.5 rotate-45" : "size-3.5"} />
            </button>
          </div>
          {descOpen ? (
            <Textarea
              ref={descRef}
              id="job-desc"
              rows={3}
              value={description}
              readOnly={bidIsHeld(job.status, job.bidState)}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 min-h-0 resize-none overflow-hidden leading-5"
            />
          ) : (
            <p className="mt-1 truncate text-sm text-muted">
              {description.trim() || "Rolled up."}
            </p>
          )}
        </div>
        <Attachments
          job={job}
          jobRef={job.number}
          locked={bidIsHeld(job.status, job.bidState)}
          onSaved={(next) => {
            qc.setQueryData(["job", next.number], next);
            onSaved();
          }}
        />
        <div className="min-w-0 sm:col-span-2" data-testid="job-info-pm">
          <Label htmlFor="pm">PM owner</Label>
          <Select id="pm" value={pmOwner} disabled={bidIsHeld(job.status, job.bidState)} onChange={(e) => setPmOwner(e.target.value)}>
            <option value="">{peopleQ.isError ? "Could not load people" : projectManagers.length ? "No project manager" : "No project managers"}</option>
            {pmOwner && !pmNames.includes(pmOwner) ? <option value={pmOwner}>{pmOwner}</option> : null}
            {projectManagers.map((person) => (
              <option key={person.id} value={person.name}>
                {person.name}{person.active ? "" : " (inactive)"}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="notes">PM notes</Label>
          <Textarea id="notes" value={pmNotes} disabled={bidIsHeld(job.status, job.bidState)} onChange={(e) => setPmNotes(e.target.value)} />
        </div>
        </div>
      </fieldset>
      </section>
      </div>
      <div role="tabpanel" id="estimate-panel-schedule" aria-labelledby="estimate-tab-schedule" hidden={tab !== "schedule"}>
      <ScheduleRollup
        panel
        job={job}
        onSaved={onSaved}
        office={
          job.officeTimeZone ? (
            <p className="px-3 text-xs text-muted" data-testid="schedule-office-zone">
              Dates follow the {job.officeName || "office"} calendar ({job.officeTimeZone}).
            </p>
          ) : null
        }
      />
      </div>
      <div role="tabpanel" id="estimate-panel-markup" aria-labelledby="estimate-tab-markup" hidden={tab !== "markup"}>
        <EstimateMarkupCard job={job} locked={markupLocked} onSaved={onSaved} />
      </div>
      <div role="tabpanel" id="estimate-panel-project-costs" aria-labelledby="estimate-tab-project-costs" hidden={tab !== "project-costs"}>
        <EstimateCostBlocks job={job} locked={markupLocked} onSaved={onSaved} kind="project" panel />
      </div>
      <div role="tabpanel" id="estimate-panel-field-costs" aria-labelledby="estimate-tab-field-costs" hidden={tab !== "field-costs"}>
        <EstimateCostBlocks job={job} locked={markupLocked} onSaved={onSaved} kind="field" panel />
      </div>
      <div role="tabpanel" id="estimate-panel-cost" aria-labelledby="estimate-tab-cost" hidden={tab !== "cost"}>
        <TotalsCard job={job} />
      </div>
      <div role="tabpanel" id="estimate-panel-material-slicer" aria-labelledby="estimate-tab-material-slicer" hidden={tab !== "material-slicer"}>
        {tab === "material-slicer" ? <MaterialSlicerTab job={job} onClose={onCloseMaterialSlicer} /> : null}
      </div>
      <div role="tabpanel" id="estimate-panel-builder" aria-labelledby="estimate-tab-builder" hidden={tab !== "builder"} className={tab === "builder" ? "flex min-h-0 flex-1 flex-col" : undefined}>
        {tab === "builder" ? <EstimateBuilder jobRef={job.number} locked={held} onSaved={onSaved} /> : null}
      </div>
    </div>
    </>
  );
}

function Changes({ job, onSaved }: { job: Job; onSaved: () => void }) {
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("0");
  const [notes, setNotes] = useState("");
  const add = useMutation({
    mutationFn: () =>
      addChange({
        data: { ref: job.number, title, amount: Number(amount) || 0, notes },
      }),
    onSuccess: () => {
      setTitle("");
      setAmount("0");
      setNotes("");
      onSaved();
    },
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteChange({ data: { ref: job.number, id } }),
    onSuccess: onSaved,
  });

  return (
    <section data-help="desk-co" data-testid="change-orders">
      <h2 className="font-display text-lg font-semibold">Change orders</h2>
      <p className="text-sm text-muted">Baseline is locked. Changes are how we stay honest.</p>
      <ul className="mt-3 divide-y divide-border overflow-hidden rounded-xl border border-border">
        {job.changes.length === 0 ? (
          <li className="px-4 py-6 text-sm text-muted">No change orders.</li>
        ) : (
          job.changes.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-4 py-3">
              <span className="w-16 text-xs font-medium tabular-nums text-muted">{c.number}</span>
              <TestBadge on={c.isTest} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{c.title}</span>
                <span className="block text-xs text-muted">{c.status}</span>
              </span>
              <span className="text-sm tabular-nums">{formatMoney(c.amount)}</span>
              <button
                type="button"
                className="text-muted hover:text-danger"
                aria-label="Delete change order"
                onClick={() => del.mutate(c.id)}
              >
                Delete
              </button>
            </li>
          ))
        )}
      </ul>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
        <Input
          className="sm:col-span-3"
          placeholder="Title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Input
          className="sm:col-span-1"
          placeholder="Amount"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Input
          className="sm:col-span-1"
          placeholder="Notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <Button
          type="button"
          size="sm"
          disabled={add.isPending || !title.trim()}
          onClick={() => add.mutate()}
        >
          Add CO
        </Button>
      </div>
    </section>
  );
}
