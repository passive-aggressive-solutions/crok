import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog } from "@/components/ui/dialog";
import { cubbyIndex, type CubbyFile } from "@/lib/cubby";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { getFieldJob, listFieldJobs, listJobYears, type FieldFile, type FieldJob } from "@/lib/field-jobs";
import { jobFilesRights } from "@/lib/job-explorer";
import type { OfficeKind } from "@/lib/office";
import { prefetchOfficeSession } from "@/lib/office-docs";
import { readStored } from "@/lib/legacy-keys";
import {
  jobsVisible,
  matchJob,
  mineFolderRows,
  officeExtFor,
  opensIn,
  parseRecent,
  placeLabel,
  pushRecent,
  recentFromPick,
  recentKey,
  saveName,
  type PickedFile,
  type PickerMode,
  type RecentEntry,
  type SaveDest,
} from "@/lib/crok-file-picker-core";

/** Remember a file this person opened, for the picker's Recent list (this browser only). */
export function rememberRecent(userId: string | null | undefined, file: PickedFile) {
  if (!userId || typeof window === "undefined") return;
  try {
    const key = recentKey(userId);
    const next = pushRecent(parseRecent(readStored(window.localStorage, key)), recentFromPick(file, Date.now()));
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Private mode or full storage: Recent just stays short.
  }
}

function readRecent(userId: string | null | undefined): RecentEntry[] {
  if (!userId || typeof window === "undefined") return [];
  try {
    return parseRecent(readStored(window.localStorage, recentKey(userId)));
  } catch {
    return [];
  }
}

type Place =
  | { source: "recent" }
  | { source: "mine"; folder: string }
  | { source: "job"; jobId: number; number: string; jobName: string; folderId: number; folder: string };

type Row = { key: string; label: string; place: string; at: string; file: PickedFile; held?: string | null };

const ROW = "flex w-full min-w-0 items-center gap-1 rounded-sm px-2 py-1 text-left text-xs";
const ON = "bg-primary/15 text-fg";
const OFF = "text-fg hover:bg-raised";

function stamp(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatDeviceDateTime(d);
}

function placeKey(p: Place) {
  if (p.source === "recent") return "recent";
  if (p.source === "mine") return `mine:${p.folder}`;
  return `job:${p.jobId}:${p.folderId}`;
}

/**
 * One file picker for CROK: My files, Jobs (job storage folders this person may reach) and Recent.
 * Open lists files the editor can open. Save as picks a folder and a name.
 * Compact: tree on the left, files on the right, the name box and buttons under them.
 */
export function CrokFilePicker({
  mode,
  kind,
  userId,
  defaultName = "",
  onClose,
  onOpen,
  onSave,
}: {
  mode: PickerMode;
  kind: OfficeKind;
  userId: string | null | undefined;
  /** Save modes: the name box starts with this (no extension). */
  defaultName?: string;
  onClose: () => void;
  onOpen?: (file: PickedFile) => void | Promise<void>;
  onSave?: (dest: SaveDest) => void | Promise<void>;
}) {
  const ext = officeExtFor(kind);
  const saving = mode !== "open";
  const title = mode === "open" ? `Open a .${ext} file` : "Save as";
  const [place, setPlace] = useState<Place>(saving ? { source: "mine", folder: "Office" } : { source: "recent" });
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [name, setName] = useState(defaultName);
  const [jobQuery, setJobQuery] = useState("");
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [openJobs, setOpenJobs] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recent] = useState<RecentEntry[]>(() => readRecent(userId));

  const mineQ = useQuery({ queryKey: ["picker-mine"], queryFn: () => cubbyIndex(), staleTime: 10_000 });
  const rightsQ = useQuery({ queryKey: ["job-files-rights"], queryFn: () => jobFilesRights(), staleTime: 60_000 });
  const showJobs = jobsVisible(mode, rightsQ.data);
  const yearsQ = useQuery({ queryKey: ["field-job-years"], queryFn: () => listJobYears(), enabled: showJobs, staleTime: 60_000 });
  const jobsQ = useQuery({
    queryKey: ["field-jobs", year],
    queryFn: () => listFieldJobs({ data: { year } }),
    enabled: showJobs,
    staleTime: 30_000,
  });
  const jobs = useMemo(() => (jobsQ.data ?? []).filter((j) => matchJob(j, jobQuery)).slice(0, 60), [jobsQ.data, jobQuery]);

  const mineFiles: CubbyFile[] = useMemo(() => mineQ.data?.files ?? [], [mineQ.data]);
  const mineFolders = useMemo(
    () => mineFolderRows(mineQ.data?.folders ?? [], mineFiles).filter((f) => !f.path.startsWith("Office/Job copies")),
    [mineQ.data, mineFiles],
  );

  useEffect(() => {
    setPicked(null);
    setError("");
  }, [place]);

  const rows: Row[] = useMemo(() => {
    if (place.source === "recent") {
      return recent
        .filter((r) => opensIn(kind, r.source === "mine" ? `${r.name}.${r.ext}` : r.filename))
        .map((r) =>
          r.source === "mine"
            ? {
                key: `m:${r.id}`,
                label: `${r.name}.${r.ext}`,
                place: placeLabel(r),
                at: stamp(new Date(r.at).toISOString()),
                file: { source: "mine", id: r.id, name: r.name, ext: r.ext, folder: r.folder },
              }
            : {
                key: `j:${r.fileId}`,
                label: r.filename,
                place: placeLabel(r),
                at: stamp(new Date(r.at).toISOString()),
                file: {
                  source: "job",
                  fileId: r.fileId,
                  filename: r.filename,
                  jobId: r.jobId,
                  number: r.number,
                  jobName: "",
                  folderId: r.folderId,
                  folder: r.folder,
                },
              },
        );
    }
    if (place.source === "mine") {
      return mineFiles
        .filter((f) => f.folder === place.folder && f.ext === ext)
        .map((f) => ({
          key: `m:${f.id}`,
          label: `${f.name}.${f.ext}`,
          place: placeLabel({ source: "mine", folder: f.folder }),
          at: stamp(f.updatedAt),
          file: { source: "mine", id: f.id, name: f.name, ext: f.ext, folder: f.folder, updatedAt: f.updatedAt },
        }));
    }
    return [];
  }, [place, recent, mineFiles, kind, ext]);

  async function confirm() {
    setError("");
    if (!saving) {
      if (!picked || !onOpen) return;
      setBusy(true);
      try {
        await onOpen(picked);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not open that file.");
      } finally {
        setBusy(false);
      }
      return;
    }
    const parsed = saveName(name, kind);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (place.source === "recent") {
      setError("Pick a folder in My files or on a job.");
      return;
    }
    const dest: SaveDest =
      place.source === "mine"
        ? { source: "mine", folder: place.folder, name: parsed.base }
        : { source: "job", jobId: place.jobId, number: place.number, folderId: place.folderId, folder: place.folder, name: parsed.base };
    setBusy(true);
    try {
      await onSave?.(dest);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save there.");
    } finally {
      setBusy(false);
    }
  }

  const isOn = (p: Place) => placeKey(p) === placeKey(place);

  return (
    <Dialog label={title} onClose={onClose} wide>
      <div className="flex items-center justify-between gap-2" data-testid="crok-file-picker" data-picker-mode={mode}>
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-xs text-muted">{saving ? `Saves as .${ext}` : `Shows .${ext} files`}</span>
      </div>
      <div className="flex min-h-0 gap-2 max-sm:flex-col">
        <nav
          aria-label="Places"
          className="h-[min(22rem,50dvh)] w-full shrink-0 overflow-y-auto rounded-sm border border-border bg-bg p-1 sm:w-52"
          data-testid="picker-places"
        >
          {!saving ? (
            <button type="button" className={`${ROW} font-medium ${isOn({ source: "recent" }) ? ON : OFF}`} onClick={() => setPlace({ source: "recent" })}>
              Recent
            </button>
          ) : null}
          <p className="px-2 pt-2 text-[10px] font-medium uppercase tracking-wide text-muted">My files</p>
          <button
            type="button"
            className={`${ROW} ${isOn({ source: "mine", folder: "" }) ? ON : OFF}`}
            onClick={() => setPlace({ source: "mine", folder: "" })}
          >
            My files
          </button>
          {mineFolders.map((f) => (
            <button
              key={f.path}
              type="button"
              className={`${ROW} ${isOn({ source: "mine", folder: f.path }) ? ON : OFF}`}
              style={{ paddingLeft: `${0.5 + (f.depth + 1) * 0.75}rem` }}
              title={`My files / ${f.path}`}
              onClick={() => setPlace({ source: "mine", folder: f.path })}
            >
              <span className="truncate">{f.name}</span>
            </button>
          ))}
          {mineQ.isError ? <p className="px-2 text-xs text-danger">Could not reach My files.</p> : null}
          {showJobs ? (
            <>
              <div className="flex items-center gap-1 px-2 pt-2">
                <p className="flex-1 text-[10px] font-medium uppercase tracking-wide text-muted">Jobs</p>
                <select
                  aria-label="Job year"
                  className="h-6 rounded-sm border border-border bg-surface px-1 text-[11px]"
                  value={year}
                  onChange={(e) => setYear(Number(e.target.value))}
                >
                  {(yearsQ.data ?? [year]).map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
              <input
                aria-label="Find a job"
                placeholder="Find a job"
                className="mx-1 my-1 h-7 w-[calc(100%-0.5rem)] rounded-sm border border-border bg-surface px-2 text-xs"
                value={jobQuery}
                onChange={(e) => setJobQuery(e.target.value)}
              />
              {jobsQ.isPending ? <p className="px-2 text-xs text-muted">Loading jobs…</p> : null}
              {jobs.map((job) => (
                <JobBranch
                  key={job.id}
                  job={job}
                  open={openJobs.has(job.id)}
                  onToggle={() =>
                    setOpenJobs((s) => {
                      const next = new Set(s);
                      if (next.has(job.id)) next.delete(job.id);
                      else next.add(job.id);
                      return next;
                    })
                  }
                  isOn={isOn}
                  onPlace={setPlace}
                />
              ))}
              {jobsQ.data && jobs.length === 0 ? <p className="px-2 text-xs text-muted">No jobs match.</p> : null}
            </>
          ) : null}
        </nav>
        <div className="flex h-[min(22rem,50dvh)] min-w-0 flex-1 flex-col rounded-sm border border-border bg-bg sm:w-[22rem]">
          {place.source === "job" ? (
            <JobFolderFiles
              place={place}
              kind={kind}
              picked={picked}
              onPick={setPicked}
              onOpen={(f) => {
                setPicked(f);
                if (!saving) void onOpen?.(f);
              }}
              saving={saving}
            />
          ) : (
            <FileRows
              rows={rows}
              picked={picked}
              saving={saving}
              empty={
                place.source === "recent"
                  ? "Nothing opened from here yet."
                  : mineQ.isPending
                    ? "Loading your files…"
                    : `No .${ext} files in this folder.`
              }
              onPick={setPicked}
              onWarm={saving ? undefined : (f) => f.source === "mine" && prefetchOfficeSession(kind, f.id)}
              onOpen={(f) => {
                setPicked(f);
                if (!saving) void onOpen?.(f);
              }}
            />
          )}
        </div>
      </div>
      {saving ? (
        <label className="flex items-center gap-2 text-xs">
          <span className="shrink-0 text-muted">Name</span>
          <input
            aria-label="File name"
            data-testid="picker-name"
            className="h-8 w-64 max-w-full rounded-sm border border-border bg-surface px-2 text-xs"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void confirm();
            }}
          />
          <span className="text-muted">.{ext}</span>
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {saving
            ? place.source === "mine"
              ? `To ${placeLabel({ source: "mine", folder: place.folder })}`
              : place.source === "job"
                ? `To ${placeLabel({ source: "job", number: place.number, folder: place.folder })}`
                : "Pick a folder"
            : picked
              ? placeLabel(picked.source === "mine" ? picked : { source: "job", number: picked.number, folder: picked.folder })
              : "Pick a file"}
        </span>
        <button type="button" className="h-8 rounded-sm border border-border bg-surface px-3 text-xs" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          data-testid="picker-confirm"
          className="h-8 rounded-sm bg-primary px-3 text-xs font-medium text-primary-fg disabled:opacity-50"
          disabled={busy || (!saving && !picked) || (saving && place.source === "recent")}
          onClick={() => void confirm()}
        >
          {busy ? (saving ? "Saving…" : "Opening…") : saving ? "Save" : "Open"}
        </button>
      </div>
      {error ? (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

function FileRows({
  rows,
  picked,
  saving,
  empty,
  onPick,
  onOpen,
  onWarm,
}: {
  rows: Row[];
  picked: PickedFile | null;
  saving: boolean;
  empty: string;
  onPick: (f: PickedFile) => void;
  onOpen: (f: PickedFile) => void;
  /** Hover or focus on a My files row starts its editor session early (S-420 prefetch). */
  onWarm?: (f: PickedFile) => void;
}) {
  const key = (f: PickedFile | null) => (!f ? "" : f.source === "mine" ? `m:${f.id}` : `j:${f.fileId}`);
  if (!rows.length) return <p className="px-3 py-2 text-xs text-muted">{empty}</p>;
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto p-1" data-testid="picker-files">
      {rows.map((row) => {
        const on = key(picked) === row.key;
        const held = Boolean(row.held);
        return (
          <li key={row.key}>
            <button
              type="button"
              className={`${ROW} ${on ? ON : OFF} disabled:cursor-not-allowed disabled:opacity-50`}
              disabled={saving || held}
              title={held ? `Checked out by ${row.held}` : row.place}
              onClick={() => onPick(row.file)}
              onDoubleClick={() => onOpen(row.file)}
              onMouseEnter={onWarm ? () => onWarm(row.file) : undefined}
              onFocus={onWarm ? () => onWarm(row.file) : undefined}
            >
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              <span className="shrink-0 text-[10px] text-muted">{held ? `Checked out by ${row.held}` : row.at}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function JobBranch({
  job,
  open,
  onToggle,
  isOn,
  onPlace,
}: {
  job: { id: number; number: string; name: string };
  open: boolean;
  onToggle: () => void;
  isOn: (p: Place) => boolean;
  onPlace: (p: Place) => void;
}) {
  const detail = useQuery({
    queryKey: ["picker-job", job.id],
    queryFn: () => getFieldJob({ data: { id: job.id } }) as Promise<FieldJob>,
    enabled: open,
    staleTime: 15_000,
  });
  const folders = detail.data?.folders ?? [];
  const to = (folderId: number, folder: string): Place => ({
    source: "job",
    jobId: job.id,
    number: job.number,
    jobName: job.name,
    folderId,
    folder,
  });
  return (
    <div>
      <button type="button" className={`${ROW} ${OFF}`} aria-expanded={open} onClick={onToggle} title={`${job.number} ${job.name}`}>
        <span aria-hidden className="w-3 shrink-0 text-muted">
          {open ? "▾" : "▸"}
        </span>
        <span className="shrink-0 tabular-nums">{job.number}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{job.name}</span>
      </button>
      {open && detail.isPending ? <p className="pl-6 text-xs text-muted">Loading folders…</p> : null}
      {open && detail.isError ? <p className="pl-6 text-xs text-danger">Could not open this job's folders.</p> : null}
      {open
        ? folders.map((f) => (
            <div key={f.id}>
              <button
                type="button"
                className={`${ROW} pl-6 ${isOn(to(f.id, f.name)) ? ON : OFF}`}
                onClick={() => onPlace(to(f.id, f.name))}
              >
                <span className="truncate">{f.name}</span>
              </button>
              {f.children.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`${ROW} pl-9 ${isOn(to(c.id, `${f.name}/${c.name}`)) ? ON : OFF}`}
                  onClick={() => onPlace(to(c.id, `${f.name}/${c.name}`))}
                >
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
            </div>
          ))
        : null}
    </div>
  );
}

function JobFolderFiles({
  place,
  kind,
  picked,
  saving,
  onPick,
  onOpen,
}: {
  place: Extract<Place, { source: "job" }>;
  kind: OfficeKind;
  picked: PickedFile | null;
  saving: boolean;
  onPick: (f: PickedFile) => void;
  onOpen: (f: PickedFile) => void;
}) {
  const detail = useQuery({
    queryKey: ["picker-job", place.jobId],
    queryFn: () => getFieldJob({ data: { id: place.jobId } }) as Promise<FieldJob>,
    staleTime: 15_000,
  });
  const files: FieldFile[] = useMemo(() => {
    for (const f of detail.data?.folders ?? []) {
      if (f.id === place.folderId) return f.files;
      for (const c of f.children) if (c.id === place.folderId) return c.files;
    }
    return [];
  }, [detail.data, place.folderId]);
  const rows: Row[] = files
    .filter((f) => opensIn(kind, f.filename))
    .map((f) => ({
      key: `j:${f.id}`,
      label: f.filename,
      place: placeLabel({ source: "job", number: place.number, folder: place.folder }),
      at: stamp(f.at),
      held: f.status === "out" && !f.mine ? f.holder || "someone" : null,
      file: {
        source: "job",
        fileId: f.id,
        filename: f.filename,
        jobId: place.jobId,
        number: place.number,
        jobName: place.jobName,
        folderId: place.folderId,
        folder: place.folder,
        at: f.at,
        heldBy: f.status === "out" && !f.mine ? f.holder : null,
      },
    }));
  return (
    <FileRows
      rows={rows}
      picked={picked}
      saving={saving}
      empty={detail.isPending ? "Loading files…" : `No .${officeExtFor(kind)} files in this folder.`}
      onPick={onPick}
      onOpen={onOpen}
    />
  );
}
