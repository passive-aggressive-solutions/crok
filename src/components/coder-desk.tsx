import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { SaveStatus } from "@/components/save/save-status";
import { useAutoSave } from "@/components/save/use-auto-save";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { cn } from "@/lib/cn";
import {
  cancelCoderJob,
  createCoderCredential,
  getCoderDesk,
  revokeCoderCredential,
  setCoderSkillEnabled,
  submitCoderJob,
  type CoderDeskView,
} from "@/lib/coder-desk";
import { LabGpuSwitch } from "@/components/lab-gpu-notice";
import { formatDeviceStamp } from "@/lib/deploys-core";
import {
  cleanTier,
  CODER_BIG_TIER_NOTE,
  CODER_QWEN4_CODE_TIER_NOTE,
  CODER_STRATA_FLASH_TIER_NOTE,
  CODER_STRATA_QWEN4_TIER_NOTE,
  type CoderTier,
} from "@/lib/coder-tier";
import { useDiagnosticsWrite } from "@/components/diagnostics-mode";
import { SystemImportDesk } from "@/components/system-import-desk";
import {
  countCoderTasks,
  countRollupRows,
  rollupCountLabel,
  rollupFailedCoderTasks,
  type CoderTaskFilter,
} from "@/lib/coder-task-rollup";

const INNER = [
  { id: "tasks", label: "Tasks" },
  { id: "import", label: "Import" },
  { id: "skills", label: "Skills" },
  { id: "runner", label: "Runner" },
] as const;

type InnerId = (typeof INNER)[number]["id"];

function DeviceTime({ iso }: { iso: string | null | undefined }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  if (!ready || !iso) return "—";
  return formatDeviceStamp(iso);
}

function engineWord(engine: string): string {
  return engine === "aider" ? "Aider" : "OpenCode";
}

function tierWord(tier: string): string {
  if (tier === "heavy") return "Heavy";
  if (tier === "big") return "Big";
  if (tier === "qwen4-code") return "Qwen4 code";
  if (tier === "strata-qwen38-flash-125b") return "Strata Qwen3.8 Flash 125B";
  if (tier === "strata-qwen4-35b") return "Strata Qwen4 35B";
  return "Fast";
}

function statusWord(status: string, cancel: boolean): string {
  if (status === "running" && cancel) return "Cancelling";
  if (status === "queued") return "Queued";
  if (status === "running") return "Running";
  if (status === "succeeded") return "Passed";
  if (status === "failed") return "Failed";
  if (status === "cancelled") return "Cancelled";
  return status;
}

export function CoderDesk() {
  const [tab, setTab] = useState<InnerId>("tasks");
  const desk = useQuery({
    queryKey: ["coder-desk"],
    queryFn: () => getCoderDesk(),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 12_000;
      if (data.running || data.queue.length) return 3_000;
      return 12_000;
    },
  });

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="coder-desk">
      <div className="shrink-0">
        <StatusLine data={desk.data} />
        <div className="mt-2 flex gap-1 overflow-x-auto border-b border-border pb-px">
          {INNER.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cn(
                "h-9 shrink-0 rounded-t-sm px-3 text-sm font-medium",
                tab === item.id ? "bg-raised text-fg" : "text-muted hover:text-fg",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto pb-4">
        {desk.isPending ? <p className="text-sm text-muted">Reading the coder desk…</p> : null}
        {desk.isError ? (
          <p className="rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
            {desk.error instanceof Error ? desk.error.message : "Could not read the coder desk."}
          </p>
        ) : null}
        {desk.data && !desk.data.ready ? (
          <p className="text-sm text-muted">The coder desk turns on when this change reaches production.</p>
        ) : null}
        {desk.data?.ready ? <LabGpuSwitch /> : null}
        {desk.data?.ready && tab === "tasks" ? <Tasks data={desk.data} /> : null}
        {desk.data?.ready && tab === "import" ? <SystemImportDesk /> : null}
        {desk.data?.ready && tab === "skills" ? <Skills data={desk.data} /> : null}
        {desk.data?.ready && tab === "runner" ? <Runner data={desk.data} /> : null}
      </div>
    </div>
  );
}

function StatusLine({ data }: { data: CoderDeskView | undefined }) {
  if (!data?.ready) return <p className="text-xs text-muted">Times are on this device.</p>;
  const runner = data.runner;
  const word = runner.liveness === "busy" ? "Busy" : runner.liveness === "idle" ? "Idle" : "No heartbeat";
  return (
    <p className="text-xs text-muted" data-testid="coder-runner-status">
      Runner {word}
      {runner.model ? ` · ${runner.model}` : ""}
      {runner.host ? ` · ${runner.host}` : ""}
      {" · "}
      <DeviceTime iso={runner.seenAt} />
    </p>
  );
}

function Tasks({ data }: { data: CoderDeskView }) {
  const canWrite = useDiagnosticsWrite();
  const qc = useQueryClient();
  const [task, setTask] = useState("");
  const [engine, setEngine] = useState<"opencode" | "aider">("opencode");
  const [tier, setTier] = useState<CoderTier>("fast");
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState("");
  const enabled = data.skills.filter((skill) => skill.enabled);
  const submit = useMutation({
    mutationFn: () => submitCoderJob({ data: { task, skills: picked, engine, tier } }),
    onSuccess: () => {
      setTask("");
      setPicked([]);
      setError("");
      void qc.invalidateQueries({ queryKey: ["coder-desk"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not queue the task."),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => cancelCoderJob({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["coder-desk"] }),
  });

  return (
    <div className="flex flex-col gap-3">
      {canWrite ? null : <p className="text-sm text-muted">Read only. IT admin, developer, and the owner account can change this desk.</p>}
      {canWrite ? (
      <form
        className="rounded-xl border border-border bg-surface p-3"
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          submit.mutate();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted" htmlFor="coder-task">
            Task
          </label>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <label className="flex items-center gap-2 text-sm" htmlFor="coder-engine">
              <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Engine</span>
              <select
                id="coder-engine"
                data-testid="coder-engine"
                value={engine}
                onChange={(event) => setEngine(event.target.value === "aider" ? "aider" : "opencode")}
                className="h-9 w-auto rounded-sm border border-border bg-bg px-2 text-sm"
              >
                <option value="opencode">OpenCode</option>
                <option value="aider">Aider</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm" htmlFor="coder-tier">
              <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Tier</span>
              <select
                id="coder-tier"
                data-testid="coder-tier"
                value={tier}
                onChange={(event) => setTier(cleanTier(event.target.value))}
                className="h-9 w-auto rounded-sm border border-border bg-bg px-2 text-sm"
              >
                <option value="fast">Fast</option>
                <option value="heavy">Heavy</option>
                <option value="big">Big</option>
                <option value="qwen4-code">Qwen4 code (opt-in)</option>
                <option value="strata-qwen38-flash-125b">Strata Qwen3.8 Flash 125B (opt-in)</option>
                <option value="strata-qwen4-35b">Strata Qwen4 35B (opt-in)</option>
              </select>
            </label>
          </div>
        </div>
        {tier === "big" ? (
          <p className="mt-2 text-xs text-warn" data-testid="coder-tier-big-note">
            {CODER_BIG_TIER_NOTE}
          </p>
        ) : null}
        {tier === "qwen4-code" ? (
          <p className="mt-2 text-xs text-muted" data-testid="coder-tier-qwen4-code-note">
            {CODER_QWEN4_CODE_TIER_NOTE}
          </p>
        ) : null}
        {tier === "strata-qwen38-flash-125b" ? (
          <p className="mt-2 text-xs text-muted" data-testid="coder-tier-strata-qwen38-flash-125b-note">
            {CODER_STRATA_FLASH_TIER_NOTE}
          </p>
        ) : null}
        {tier === "strata-qwen4-35b" ? (
          <p className="mt-2 text-xs text-muted" data-testid="coder-tier-strata-qwen4-35b-note">
            {CODER_STRATA_QWEN4_TIER_NOTE}
          </p>
        ) : null}
        <textarea
          id="coder-task"
          value={task}
          onChange={(event) => setTask(event.target.value)}
          rows={4}
          maxLength={4000}
          placeholder="What should the local coder change?"
          className="mt-2 w-full resize-none rounded-sm border border-border bg-bg px-3 py-2 text-sm"
        />
        <p className="mt-1 text-xs text-muted">
          Do not paste a credential. {engineWord(engine)} opens a pull request and does not merge.
        </p>
        {enabled.length ? (
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
            {enabled.map((skill) => (
              <label key={skill.slug} className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={picked.includes(skill.slug)}
                  onChange={(event) => {
                    setPicked((current) =>
                      event.target.checked ? [...current, skill.slug] : current.filter((slug) => slug !== skill.slug),
                    );
                  }}
                />
                {skill.name}
              </label>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted">Every skill is turned off. Turn one on under Skills.</p>
        )}
        <div className="mt-2 flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!task.trim() || submit.isPending}>
            Submit
          </Button>
          {error ? (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </form>
      ) : null}

      {data.running ? (
        <section className="rounded-xl border border-warn/50 bg-surface p-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusDot tone="warn" label="Running" />
            <h2 className="text-sm font-semibold">{statusWord(data.running.status, data.running.cancelRequested)}</h2>
            <span className="text-xs font-medium">{engineWord(data.running.engine)}</span>
            <span className="text-xs text-muted">{tierWord(data.running.tier)}</span>
            <span className="font-mono text-xs text-muted">{data.running.branch}</span>
            {canWrite ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => cancel.mutate(data.running!.id)}>
                Cancel
              </Button>
            ) : null}
          </div>
          <p className="mt-2 text-sm">{data.running.task}</p>
          <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded-sm bg-bg p-2 font-mono text-xs">
            {data.running.log || "Waiting for the log…"}
          </pre>
        </section>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-3">
        <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Queue</h2>
        {data.queue.length ? (
          <ul className="mt-2 divide-y divide-border">
            {data.queue.map((job) => (
              <li key={job.id} className="flex items-start gap-2 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate">{job.task}</p>
                  <p className="text-xs text-muted">
                    {engineWord(job.engine)}
                    {" · "}
                    {tierWord(job.tier)}
                    {" · "}
                    Queued <DeviceTime iso={job.createdAt} />
                    {job.skills.length ? ` · ${job.skills.join(", ")}` : ""}
                  </p>
                </div>
                {canWrite ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => cancel.mutate(job.id)}>
                    Cancel
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted">Nothing is waiting.</p>
        )}
      </section>

      <History jobs={data.history} />
    </div>
  );
}

type CoderHistoryJob = CoderDeskView["history"][number];

const FILTERS: { id: CoderTaskFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "passed", label: "Passed" },
  { id: "failed", label: "Failed" },
];

function HistoryJob({
  job,
  detail,
  nested,
}: {
  job: CoderHistoryJob;
  detail?: boolean;
  nested?: boolean;
}) {
  const failed = job.status === "failed" || job.status === "cancelled";
  return (
    <li className={cn("py-2 text-sm", nested && "pl-5")}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{statusWord(job.status, false)}</span>
        <span className="text-xs font-medium">{engineWord(job.engine)}</span>
        <span className="text-xs text-muted">{tierWord(job.tier)}</span>
        <span className="text-xs text-muted">
          <DeviceTime iso={job.finishedAt ?? job.createdAt} />
        </span>
        {job.branch ? <span className="font-mono text-xs">{job.branch}</span> : null}
        {job.prUrl ? (
          <a href={job.prUrl} target="_blank" rel="noreferrer" className="text-xs text-primary underline">
            Pull request
          </a>
        ) : null}
      </div>
      <p className={cn("text-muted", detail ? "whitespace-pre-wrap break-words" : "truncate")}>{job.task}</p>
      {job.checks.length ? (
        <p className="text-xs text-muted">
          {job.checks.map((check) => `${check.name} ${check.status}`).join(" · ")}
        </p>
      ) : null}
      {job.error ? <p className="text-xs text-danger">{job.error}</p> : null}
      {detail && failed && job.log ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-muted">Log</summary>
          <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap rounded-sm bg-bg p-2 font-mono text-xs">
            {job.log}
          </pre>
        </details>
      ) : null}
    </li>
  );
}

function History({ jobs }: { jobs: CoderHistoryJob[] }) {
  const [filter, setFilter] = useState<CoderTaskFilter>("all");
  const [expandAll, setExpandAll] = useState(false);
  // Groups whose open state differs from the Expand/Roll up all setting.
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const counts = countCoderTasks(jobs);
  const rows = rollupFailedCoderTasks(jobs, filter);
  const rollups = countRollupRows(rows);
  const isOpen = (key: string) => (flipped.has(key) ? !expandAll : expandAll);
  const toggle = (key: string) =>
    setFlipped((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <>
      {jobs.length ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="coder-task-filters">
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter task history">
            {FILTERS.map((item) => {
              const on = filter === item.id;
              const count = item.id === "passed" ? counts.passed : item.id === "failed" ? counts.failed : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter(item.id)}
                  className={cn(
                    "h-7 rounded-full border px-2 text-xs",
                    on ? "border-border-strong bg-raised text-fg" : "border-border text-muted hover:text-fg",
                  )}
                >
                  {item.label}
                  {count === null ? "" : ` (${count})`}
                </button>
              );
            })}
          </div>
          {filter === "all" && rollups ? (
            <button
              type="button"
              aria-pressed={expandAll}
              onClick={() => {
                setExpandAll((current) => !current);
                setFlipped(new Set());
              }}
              className="ml-auto h-7 rounded-sm px-2 text-xs text-muted hover:text-fg"
              data-testid="coder-task-expand-all"
            >
              {expandAll ? "Roll up failed" : "Expand failed"}
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-3">
        <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">History</h2>
        {jobs.length ? (
          rows.length ? (
            <ul className="mt-2 divide-y divide-border" data-testid="coder-task-history">
              {rows.map((row) => {
                if (row.kind === "job") return <HistoryJob key={row.key} job={row.job} detail={filter === "failed"} />;
                const open = isOpen(row.key);
                return (
                  <Fragment key={`rollup-${row.key}`}>
                    <li className="py-1 text-sm">
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => toggle(row.key)}
                        className="flex w-full flex-wrap items-center gap-2 rounded-sm py-1 text-left text-xs text-muted hover:text-fg"
                        data-testid="coder-task-rollup"
                      >
                        {open ? (
                          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                        ) : (
                          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
                        )}
                        <span className="font-medium text-danger">{rollupCountLabel(row)}</span>
                        <span>
                          {row.jobs.length > 1 ? (
                            <>
                              <DeviceTime iso={row.oldestAt} />
                              {" – "}
                              <DeviceTime iso={row.newestAt} />
                            </>
                          ) : (
                            <DeviceTime iso={row.newestAt} />
                          )}
                        </span>
                        <span className="sr-only">{open ? "Hide these jobs" : "Show these jobs"}</span>
                      </button>
                    </li>
                    {open ? row.jobs.map((job) => <HistoryJob key={job.id} job={job} detail nested />) : null}
                  </Fragment>
                );
              })}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">
              {filter === "passed" ? "No passed jobs in this history." : "No failed or cancelled jobs in this history."}
            </p>
          )
        ) : (
          <p className="mt-2 text-sm text-muted">No finished jobs yet.</p>
        )}
      </section>
    </>
  );
}

function Skills({ data }: { data: CoderDeskView }) {
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-surface px-3">
      {data.skills.map((skill) => (
        <SkillRow key={skill.slug} skill={skill} />
      ))}
    </ul>
  );
}

function SkillRow({ skill }: { skill: CoderDeskView["skills"][number] }) {
  const canWrite = useDiagnosticsWrite();
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(skill.enabled);
  const save = useMutation({
    mutationFn: (next: boolean) => setCoderSkillEnabled({ data: { slug: skill.slug, enabled: next } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["coder-desk"] }),
  });
  const auto = useAutoSave({
    value: enabled,
    saved: skill.enabled,
    mode: "instant",
    onSave: (next) => save.mutateAsync(next),
  });
  return (
    <li className="flex flex-wrap items-start gap-3 py-3 text-sm" data-testid="coder-skill">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{skill.name}</p>
        <p className="text-muted">{skill.description}</p>
        <p className="mt-1 text-xs text-muted">
          {skill.license} · {skill.version} · {skill.source}
          {skill.commit ? ` @ ${skill.commit.slice(0, 12)}` : ""}
        </p>
      </div>
      {canWrite ? (
        <label className="flex min-h-10 items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          On
        </label>
      ) : (
        <span className="text-sm text-muted">{skill.enabled ? "On" : "Off"}</span>
      )}
      {canWrite ? <SaveStatus status={auto.status} onRetry={auto.retry} /> : null}
    </li>
  );
}

function Runner({ data }: { data: CoderDeskView }) {
  const canWrite = useDiagnosticsWrite();
  const qc = useQueryClient();
  const [label, setLabel] = useState("the coder container");
  const [revealed, setRevealed] = useState("");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () => createCoderCredential({ data: { label } }),
    onSuccess: (row) => {
      setRevealed(row.token);
      setError("");
      void qc.invalidateQueries({ queryKey: ["coder-desk"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not create the credential."),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeCoderCredential({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["coder-desk"] }),
  });
  const word = data.runner.liveness === "busy" ? "Busy" : data.runner.liveness === "idle" ? "Idle" : "No heartbeat";

  return (
    <div className="flex flex-col gap-3">
      <section className="rounded-xl border border-border bg-surface p-3">
        <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">the coder container</h2>
        <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
          <Field label="Heartbeat">
            <DeviceTime iso={data.runner.seenAt} />
          </Field>
          <Field label="State">{word}</Field>
          <Field label="Model">{data.runner.model || "—"}</Field>
          <Field label="OpenCode">{data.runner.engines.opencode ? data.runner.version : "Not available"}</Field>
          <Field label="Aider">{data.runner.engines.aider ? data.runner.aiderVersion : "Not available"}</Field>
        </dl>
        <p className="mt-2 text-xs text-muted" data-testid="coder-engines">
          {data.runner.engines.opencode || data.runner.engines.aider
            ? `Available: ${[data.runner.engines.opencode ? "OpenCode" : "", data.runner.engines.aider ? "Aider" : ""].filter(Boolean).join(", ")}.`
            : "The runner has not reported an engine."}
        </p>
        <p className="mt-2 text-xs text-muted">One job runs at a time. The GPU loads the coder model when a job starts, and other jobs wait.</p>
      </section>
      <section className="rounded-xl border border-border bg-surface p-3">
        <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Machine credential</h2>
        <p className="mt-2 text-sm text-muted">
          Create one for the runner. It is shown once, then only a prefix is kept here. The server stores a hash.
        </p>
        {canWrite ? (
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setRevealed("");
            create.mutate();
          }}
        >
          <label className="text-sm" htmlFor="coder-cred-label">
            Label
          </label>
          <input
            id="coder-cred-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={80}
            className="h-9 w-[12rem] max-w-full rounded-sm border border-border bg-bg px-2 text-sm"
          />
          <Button type="submit" size="sm" disabled={create.isPending}>
            Create credential
          </Button>
        </form>
        ) : null}
        {error ? (
          <p className="mt-2 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        {revealed ? (
          <div className="mt-2 rounded-sm border border-warn/50 bg-bg p-2">
            <p className="text-xs text-muted">Copy this into the runner file on the coder container. This page will not show it again.</p>
            <pre className="mt-1 overflow-x-auto font-mono text-xs">{revealed}</pre>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRevealed("")}>
              Hide
            </Button>
          </div>
        ) : null}
        <ul className="mt-3 divide-y divide-border">
          {data.credentials.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1">
                {row.label} · <span className="font-mono text-xs">{row.prefix}</span>
                <span className="block text-xs text-muted">
                  <DeviceTime iso={row.createdAt} />
                  {row.revokedAt ? " · Revoked" : ""}
                </span>
              </span>
              {canWrite && !row.revokedAt ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => revoke.mutate(row.id)}>
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
          {data.credentials.length ? null : <li className="py-2 text-sm text-muted">No credential yet.</li>}
        </ul>
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}
