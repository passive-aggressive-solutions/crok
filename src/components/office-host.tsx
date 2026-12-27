import { useEffect, useRef, useState } from "react";
import { formatLocalTime } from "@/lib/clock-time";
import { officeFileType, officeLabel, officeOrigin, preloadOfficeApi, waitForOfficeApi, type OfficeKind } from "@/lib/office";
import { officeReachDetail } from "@/lib/office-reach";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { CrokFilePicker } from "@/components/crok-file-picker";
import { moveFile, renameFile } from "@/lib/cubby";
import type { SaveDest } from "@/lib/crok-file-picker-core";
import type { JobLink } from "@/lib/office-job-open";
import { installOfficeFrameGuard } from "@/lib/office-frame-guard.mjs";
import {
  officeFrameAllow,
  officeFrameDropsSandbox,
  officeStallView,
  officeStallReport,
  officeWaitLimit,
  type OfficeWait,
} from "@/lib/office-load-core";
import { forceSaveOfficeDoc, officeDocInfo, OFFICE_DOC_ID, openOfficeSession, renameOfficeDoc, type OfficeDoc } from "@/lib/office-docs";
import { editorRename } from "@/lib/office-filemenu-core";
import { officeOpenEvent, officeOpenTiming, takeOfficeOpenClick } from "@/lib/office-open-timing";
import { saveOfficeToJobFile, storeOfficeToJob } from "@/lib/office-save";
import { reportOfficeStall } from "@/lib/office-stall";

type Props = {
  kind: OfficeKind;
  pane?: string;
  /** Doc id, "new" or "slot". Read once when the editor opens; the desk remounts to open another. */
  docId: string;
  /** Current file name (tab name), without the extension. The tab renames the file. */
  docName?: string;
  /** The signer told us which doc this editor is showing (id, name, version). */
  onDoc?: (doc: OfficeDoc) => void;
  /** The doc no longer exists (deleted, or a "new" doc that was never saved). */
  onMissing?: () => void;
  /**
   * User pressed Close: the desk saves and empties this tab (or drops it).
   * `pushed` is true when a job file got this editor's last changes, so the
   * desk may remove the My Files working copy.
   */
  onClose?: (doc: OfficeDoc | null, opts: { pushed: boolean; then: "empty" | "remove" }) => void;
  /** Name for a new blank ("Spreadsheet 2026-12-10 9.58 AM"). */
  newName?: string;
  /** Opened from (or saved as) a job file: saves go back to it. */
  link?: JobLink | null;
  /** The desk asked this tab to close (× on the tab); same path as the Close button. */
  closeRequest?: { n: number; then: "empty" | "remove" };
  /** File → Rename… in the editor renamed this file (no extension). The desk renames the tab. */
  onRenamed?: (name: string) => void;
  /** Save as moved or renamed this file, or linked / unlinked a job file. */
  onSavedAs?: (change: { doc?: OfficeDoc; link?: JobLink | null }) => void;
  /** First edit in this file (a blank is no longer untouched). */
  onTouched?: () => void;
};

/** How long a floating note stays. */
const NOTE_MS = 8_000;

/** Seconds of quiet after the editor saves before a linked job file gets the changes. */
const JOB_PUSH_IDLE_MS = 20_000;

type Export =
  | { type: "job-new"; jobId: number; folderId: number; number: string; filename: string }
  | { type: "job-push"; fileId: number; quiet: boolean };

type DocsEditor = {
  destroyEditor?: () => void;
  downloadAs?: (type: string) => void;
};

declare global {
  interface Window {
    DocsAPI?: { DocEditor: new (id: string, config: Record<string, unknown>) => DocsEditor };
  }
}

export function OfficeHost({
  kind,
  pane = "1",
  docId,
  docName,
  onDoc,
  onMissing,
  onClose,
  newName,
  link = null,
  closeRequest,
  onRenamed,
  onSavedAs,
  onTouched,
}: Props) {
  const origin = officeOrigin();
  const label = officeLabel(kind);
  const ext = officeFileType(kind);
  const { user, isPending } = useCurrentUserState();
  const slot = `crok-office-${kind}-${pane}`;
  const editorRef = useRef<DocsEditor | null>(null);
  /** The export (downloadAs) in flight and who is waiting on it. */
  const pendingExport = useRef<{ action: Export; resolve: () => void; reject: (err: Error) => void } | null>(null);
  const dirty = useRef(false);
  /** Edits since the linked job file last got them. */
  const changedSincePush = useRef(false);
  const pushTimer = useRef(0);
  const openDoc = useRef(docId);
  const newNameRef = useRef(newName);
  const linkRef = useRef(link);
  linkRef.current = link;
  const touchedRef = useRef(onTouched);
  touchedRef.current = onTouched;
  const docRef = useRef<OfficeDoc | null>(null);
  const handlers = useRef({ onDoc, onMissing });
  handlers.current = { onDoc, onMissing };
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [filename, setFilename] = useState(() => `${docName?.trim() || newName?.trim() || label}.${ext}`);
  const [status, setStatus] = useState<"loading" | "up" | "down" | "need-signer" | "editor" | "app-ready" | "ready" | "stalled">("loading");
  const [stallStage, setStallStage] = useState<OfficeWait>("editor");
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState("");
  const [note, setNote] = useState("");
  // A note floats over the bottom of the editor (no row of its own) and fades after a few seconds.
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(""), NOTE_MS);
    return () => window.clearTimeout(t);
  }, [note]);
  const [picker, setPicker] = useState<"save" | null>(null);

  useEffect(() => {
    preloadOfficeApi(origin);
  }, [origin]);

  useEffect(() => {
    const base = (docName?.trim() || newName?.trim() || label).replace(new RegExp(`\\.${ext}$`, "i"), "");
    setFilename(`${base}.${ext}`);
  }, [docName, newName, ext, label]);

  useEffect(() => {
    if (isPending) return;
    let gone = false;
    let waitTimer = 0;
    function loadApi(): Promise<void> {
      if (window.DocsAPI) return Promise.resolve();
      if (!document.getElementById("crok-onlyoffice-api")) preloadOfficeApi(origin);
      return waitForOfficeApi({
        ready: () => Boolean(window.DocsAPI),
        script: () => document.getElementById("crok-onlyoffice-api"),
      });
    }

    /** The editor's export is ready: store it on the job (virus scan runs on the server). */
    async function takeDownload(url: string) {
      const waiting = pendingExport.current;
      pendingExport.current = null;
      if (!waiting) return;
      const { action } = waiting;
      try {
        if (action.type === "job-new") {
          setNote("Checking the file, then storing it on the job…");
          const saved = await storeOfficeToJob({
            data: { filename: action.filename, sourceUrl: url, fieldJobId: action.jobId, folderId: action.folderId },
          });
          changedSincePush.current = false;
          handlersSaved.current?.({
            link: {
              fileId: saved.fileId,
              jobId: action.jobId,
              number: saved.number,
              folder: saved.folder,
              folderId: action.folderId,
              filename: saved.filename,
            },
          });
          setNote(`Saved to job ${saved.number} / ${saved.folder} as ${saved.filename}. Saves now go to the job.`);
        } else {
          if (!action.quiet) setNote("Checking the file, then saving it to the job…");
          const saved = await saveOfficeToJobFile({ data: { fileId: action.fileId, sourceUrl: url } });
          changedSincePush.current = false;
          setNote(`Saved to job ${saved.number} / ${saved.folder} at ${formatLocalTime(new Date())}.`);
        }
        waiting.resolve();
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not store that file";
        setNote(message);
        waiting.reject(new Error(message));
      }
    }

    async function openEditor() {
      setStatus("loading");
      setDetail(`Opening ${label}…`);
      if (!user?.id) {
        setStatus("down");
        setDetail(`Sign in to open ${label}.`);
        return;
      }
      try {
        // The ticket inside proves who we are; the signer only serves this user's files.
        const times = {
          clickAt: takeOfficeOpenClick(openDoc.current),
          ticketAt: 0,
          sessionAt: 0,
          editorAt: 0,
          appReadyAt: 0,
          documentReadyAt: 0,
        };
        const sessionP = openOfficeSession(kind, pane, openDoc.current, openDoc.current === "new" ? newNameRef.current : undefined, {
          onTicket: () => {
            times.ticketAt = Date.now();
          },
          onSession: () => {
            const now = Date.now();
            if (!times.ticketAt) times.ticketAt = now;
            times.sessionAt = now;
          },
        }).catch((err: unknown) => (err instanceof Error ? err : new Error(String(err))));
        await loadApi();
        if (gone) return;
        if (!window.DocsAPI) throw new Error("DocsAPI missing after api.js");
        setStatus("up");
        const session = await sessionP;
        if (gone) return;
        if (session instanceof Error) {
          if (/ticket|sign|Unauthorized|auth/i.test(session.message)) {
            setStatus("down");
            setDetail(`Could not confirm your sign-in for ${label}.`);
            return;
          }
          throw session;
        }
        if (session.status === "missing") {
          handlers.current.onMissing?.();
          return;
        }
        if (session.status === "no-signer") {
          setStatus("need-signer");
          setDetail("The office host has no session page yet.");
          return;
        }
        if (session.status !== "ok") {
          setStatus("down");
          setDetail(`The office host did not accept your sign-in.`);
          return;
        }
        if (session.doc) {
          docRef.current = session.doc;
          setFilename(`${session.doc.name}.${ext}`);
          handlers.current.onDoc?.(session.doc);
        }
        editorRef.current?.destroyEditor?.();
        editorRef.current = null;
        const node = document.getElementById(slot);
        if (!node?.parentNode) throw new Error("editor slot missing");
        // DocsAPI swaps the placeholder for an iframe with no id, and the browser
        // reads `allow` when the frame is inserted. Stamp it during insertion.
        const releaseFrameGuard = installOfficeFrameGuard(node.parentNode, node, (frame) => {
          frame.setAttribute("allow", officeFrameAllow(frame.getAttribute("allow")));
          if (officeFrameDropsSandbox(frame.getAttribute("sandbox"))) frame.removeAttribute("sandbox");
        });
        let settled = false;
        let waitStage: OfficeWait = "editor";
        let waitStarted = Date.now();
        const stopWait = () => window.clearTimeout(waitTimer);
        const arm = (stage: OfficeWait) => {
          stopWait();
          waitStage = stage;
          waitStarted = Date.now();
          waitTimer = window.setTimeout(() => {
            if (gone || settled) return;
            settled = true;
            const waitedMs = Date.now() - waitStarted;
            setStallStage(stage);
            setStatus("stalled");
            setDetail("");
            void reportOfficeStall({ data: officeStallReport({ stage, kind, waitedMs }) }).catch(() => {});
          }, officeWaitLimit(stage));
        };
        times.editorAt = Date.now();
        try {
          editorRef.current = new window.DocsAPI.DocEditor(slot, {
          ...session.config,
          events: {
            onAppReady: () => {
              times.appReadyAt = Date.now();
              if (gone || settled || waitStage !== "editor") return;
              setStatus("app-ready");
              setDetail("");
              arm("app-ready");
            },
            onDocumentReady: () => {
              times.documentReadyAt = Date.now();
              if (!gone) {
                const timing = officeOpenTiming({ kind, ...times });
                void reportOfficeStall({ data: officeOpenEvent(timing) }).catch(() => {});
              }
              if (gone || settled) return;
              settled = true;
              stopWait();
              setStatus("ready");
              setDetail("");
            },
            onError: (event: { data?: { errorCode?: number } }) => {
              if (gone || settled) return;
              settled = true;
              stopWait();
              const errorCode = typeof event?.data?.errorCode === "number" ? event.data.errorCode : undefined;
              const waitedMs = Date.now() - waitStarted;
              setStatus("down");
              setDetail(typeof errorCode === "number" ? `${label} reported an error (${errorCode}).` : `${label} reported an error.`);
              void reportOfficeStall({ data: officeStallReport({ stage: "error", kind, waitedMs, errorCode }) }).catch(() => {});
            },
            onDownloadAs: (event: { data?: { url?: string } | string }) => {
              const url = typeof event.data === "string" ? event.data : event.data?.url;
              if (url) void takeDownload(url);
            },
            onDocumentStateChange: (event: { data?: boolean }) => {
              const now = event?.data === true;
              if (now) {
                if (!changedSincePush.current) touchedRef.current?.();
                changedSincePush.current = true;
                window.clearTimeout(pushTimer.current);
              } else if (dirty.current && linkRef.current && !linkRef.current.readOnly) {
                // The editor just saved to My Files. After a quiet spell, the job file gets it too.
                window.clearTimeout(pushTimer.current);
                pushTimer.current = window.setTimeout(() => void pushToJobRef.current(true), JOB_PUSH_IDLE_MS);
              }
              dirty.current = now;
            },
            // ONLYOFFICE shows these in its own File menu only when the event is declared
            // (api.js sets editorConfig.canRequestSaveAs / canRename / canRequestClose from them).
            // events is not part of the signed config, so the signer's token stays valid.
            onRequestSaveAs: () => {
              if (!gone) fileMenu.current.saveAs();
            },
            onRequestRename: (event: { data?: unknown }) => {
              if (!gone) void fileMenu.current.rename(event?.data);
            },
            onRequestClose: () => {
              if (!gone) void fileMenu.current.close();
            },
          },
        });
        } finally {
          releaseFrameGuard();
        }
        if (!settled && waitStage === "editor") {
          arm("editor");
          setStatus("editor");
          setDetail("");
        }
      } catch (err) {
        if (gone) return;
        const message = err instanceof Error ? err.message : "Could not open the editor";
        if (message === "gone") return;
        const reach = officeReachDetail(message, label, formatLocalTime(new Date()));
        if (message.includes("api.js")) {
          setStatus("down");
          setDetail(
            message.includes("timed out")
              ? `${label} did not finish loading. The office editor took too long to answer.`
              : `Could not load api.js from ${origin}.`,
          );
        } else if (reach) {
          setStatus("down");
          setDetail(reach);
        } else {
          setStatus("down");
          setDetail(message);
        }
      }
    }

    void openEditor();
    return () => {
      gone = true;
      window.clearTimeout(waitTimer);
      window.clearTimeout(pushTimer.current);
      // Destroying the editor disconnects it; the document server saves ~10 s later.
      try {
        editorRef.current?.destroyEditor?.();
      } catch {
        // The editor frame may already be gone with the page.
      }
      editorRef.current = null;
    };
  }, [kind, origin, label, ext, isPending, user?.id, pane, slot, retry]);

  const filenameRef = useRef(filename);
  filenameRef.current = filename;
  const handlersSaved = useRef(onSavedAs);
  handlersSaved.current = onSavedAs;

  /** Ask the editor for its current file; takeDownload stores it. One export at a time. */
  function exportNow(action: Export): Promise<void> {
    if (!editorRef.current?.downloadAs) return Promise.reject(new Error("The editor is not ready yet."));
    if (pendingExport.current) return Promise.reject(new Error("Still saving the last change. Try again in a moment."));
    return new Promise<void>((resolve, reject) => {
      pendingExport.current = { action, resolve, reject };
      editorRef.current?.downloadAs?.(ext);
    });
  }

  /** Linked job file: send this editor's changes back to it. */
  async function pushToJob(quiet: boolean): Promise<boolean> {
    const l = linkRef.current;
    if (!l || l.readOnly) return false;
    try {
      const id = docRef.current?.id || openDoc.current;
      if (OFFICE_DOC_ID.test(id)) await forceSaveOfficeDoc(id).catch(() => null);
      await exportNow({ type: "job-push", fileId: l.fileId, quiet });
      return true;
    } catch (err) {
      if (!quiet || !(err instanceof Error && /Still saving/.test(err.message))) {
        setNote(err instanceof Error ? err.message : "Could not save to the job.");
      }
      return false;
    }
  }
  const pushToJobRef = useRef(pushToJob);
  pushToJobRef.current = pushToJob;

  /**
   * Save as from the picker (File → Save copy as… in the editor).
   * My files: renames and moves this file (it stays the file you are editing).
   * Job: stores it in that job folder and later saves go there.
   */
  async function saveTo(dest: SaveDest) {
    const id = docRef.current?.id || openDoc.current;
    const filename = `${dest.name}.${ext}`;
    if (dest.source === "job") {
      await exportNow({ type: "job-new", jobId: dest.jobId, folderId: dest.folderId, number: dest.number, filename });
      setPicker(null);
      return;
    }
    if (!OFFICE_DOC_ID.test(id)) throw new Error("The editor is still opening. Try again in a moment.");
    await forceSaveOfficeDoc(id).catch(() => null);
    const info = await officeDocInfo(id).catch(() => null);
    const stored = info?.saved === true;
    let doc: OfficeDoc | undefined;
    if (stored) {
      if ((info?.folder ?? "") !== dest.folder) await moveFile(id, dest.folder);
      const renamed = await renameFile(id, filename);
      doc = { ...(info as OfficeDoc), name: renamed.file.name, folder: renamed.file.folder };
    } else {
      // A blank nobody typed in yet has no stored file to move; it can still take the name.
      doc = await renameOfficeDoc(id, dest.name);
    }
    docRef.current = doc;
    setFilename(`${doc.name}.${ext}`);
    handlersSaved.current?.({ doc, link: null });
    setNote(
      stored || dest.folder === "Office"
        ? `Saved as ${filename} in My files / ${dest.folder || "(top)"}.`
        : `Named ${filename}. It saves to My files / Office until you type in it; then File → Save copy as… can move it.`,
    );
    setPicker(null);
  }

  async function onPressClose(then: "empty" | "remove" = "empty") {
    let pushed = false;
    const l = linkRef.current;
    if (l && !l.readOnly) {
      window.clearTimeout(pushTimer.current);
      if (dirty.current || changedSincePush.current) {
        pushed = await pushToJob(false);
        if (!pushed) return;
      } else {
        pushed = true;
      }
    }
    onCloseRef.current?.(docRef.current, { pushed, then });
  }

  /** File → Rename… in the editor. Same rules and same API as the tab rename. */
  async function renameFromEditor(data: unknown) {
    const current = (docRef.current?.name || filenameRef.current.replace(new RegExp(`\\.${ext}$`, "i"), "")).trim();
    const parsed = editorRename(data, ext, current);
    if (!parsed.ok) {
      if (parsed.error) setNote(parsed.error);
      return;
    }
    const id = docRef.current?.id || openDoc.current;
    if (OFFICE_DOC_ID.test(id)) {
      try {
        const doc = await renameOfficeDoc(id, parsed.name);
        docRef.current = { ...(docRef.current ?? doc), ...doc };
        setFilename(`${doc.name}.${ext}`);
        renamedRef.current?.(doc.name);
      } catch {
        setNote("Could not rename the file on the office host.");
      }
      return;
    }
    // A blank the host has not stored yet: the tab takes the name; the host names it on first save.
    setFilename(`${parsed.name}.${ext}`);
    renamedRef.current?.(parsed.name);
  }

  const renamedRef = useRef(onRenamed);
  renamedRef.current = onRenamed;
  const fileMenu = useRef<{ saveAs: () => void; rename: (data: unknown) => Promise<void>; close: () => Promise<void> }>({
    saveAs: () => {},
    rename: async () => {},
    close: async () => {},
  });
  fileMenu.current = {
    saveAs: () => setPicker("save"),
    rename: renameFromEditor,
    close: () => onPressClose("remove"),
  };

  // × on the tab goes through the same Close (a linked job file gets its last changes first).
  const lastCloseRequest = useRef(closeRequest?.n ?? 0);
  useEffect(() => {
    if (!closeRequest || closeRequest.n === lastCloseRequest.current) return;
    lastCloseRequest.current = closeRequest.n;
    void onPressClose(closeRequest.then);
  });

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {note ? (
        <div
          role="status"
          data-testid="office-note"
          className="pointer-events-none absolute bottom-8 left-1/2 z-20 max-w-[90%] -translate-x-1/2 rounded-sm border border-border bg-surface px-3 py-1.5 text-xs text-fg shadow"
        >
          {note}
        </div>
      ) : null}
      {picker ? (
        <CrokFilePicker
          mode={picker}
          kind={kind}
          userId={user?.id}
          defaultName={(docRef.current?.name || filename.replace(new RegExp(`\\.${ext}$`, "i"), "")).trim()}
          onClose={() => setPicker(null)}
          onSave={(dest) => saveTo(dest)}
        />
      ) : null}
      {status !== "ready" && status !== "stalled" && status !== "editor" && status !== "app-ready" ? (
        <p className="px-3 py-2 text-sm text-muted sm:px-4">
          {detail || `Opening ${label}…`}
          {status === "down" ? (
            <>
              {" "}
              <button type="button" className="underline" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className={status === "stalled" ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          <div id={slot} className="min-h-0 flex-1 overflow-hidden bg-bg" />
        </div>
        {status === "stalled" ? (
          <OfficeStall label={label} stage={stallStage} onReload={() => setRetry((n) => n + 1)} />
        ) : null}
      </div>
    </div>
  );
}

function OfficeStall({ label, stage, onReload }: { label: string; stage: OfficeWait; onReload: () => void }) {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const copy = officeStallView(stage, label, agent);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-start justify-center gap-3 px-4 py-8">
      <p className="text-sm font-medium">{copy.title}</p>
      <p className="max-w-md text-sm text-muted">{copy.detail}</p>
      <button type="button" className="h-8 rounded-sm bg-primary px-3 text-xs font-medium text-primary-fg" onClick={onReload}>
        {copy.reload}
      </button>
      {copy.hints.map((hint) => (
        <p key={hint} className="max-w-md text-xs text-muted">{hint}</p>
      ))}
    </div>
  );
}
