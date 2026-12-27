import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { FolderOpen } from "lucide-react";
import { OfficeHost } from "@/components/office-host";
import { CrokFilePicker, rememberRecent } from "@/components/crok-file-picker";
import { openCrokHelp } from "@/components/crok-helper";
import { officeFileType, type OfficeKind } from "@/lib/office";
import { officeBaseName } from "@/lib/office-name-core";
import { officeTabTip, tabCloseThen } from "@/lib/office-filemenu-core";
import { closeOutcome, officeCloseTarget, readOfficeReturn } from "@/lib/office-close-return";
import { useSplitPlacement } from "@/components/use-pane-embed";
import {
  deleteOfficeDoc,
  forceSaveOfficeDoc,
  officeDocInfo,
  OFFICE_DOC_ID,
  renameOfficeDoc,
  type OfficeDoc,
} from "@/lib/office-docs";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { myOfficeTimeZone } from "@/lib/office-locations";
import { readStored } from "@/lib/legacy-keys";
import { onOfficeOpen, takeOfficeIntent, takeOfficeOpen } from "@/lib/office-open";
import { markOfficeOpenClick } from "@/lib/office-open-timing";
import {
  arrivalWantsBlank,
  BLANK_NAME_DEFAULT_TIME_ZONE,
  blankOfficeLabel,
  blankOfficeName,
  blankTarget,
  officeHasBlank,
} from "@/lib/office-direct-core";
import type { PickedFile } from "@/lib/crok-file-picker-core";
import { cleanJobLink, copyJobFileForEditing, type JobLink } from "@/lib/office-job-open";
import { PHONE_TAPS } from "@/lib/tap";
import { scheduleOfficeRepaint } from "@/lib/office-repaint";

/** A file the desk just closed; the document server is still saving it. */
type Closing = { version: number; since: number; name: string };

const MAX_PANES = 4;
const PANE_IDS = ["1", "2", "3", "4"];
/** Give up waiting for the close-time save after this; Open works again. */
const CLOSE_WAIT_MS = 45_000;

/**
 * docId: a saved doc id, "new" (blank, not yet created on the host),
 * null (empty tab: New and Open), or undefined (tab saved before
 * documents existed; opens the file that tab used to autosave into).
 * blank: opened as a new blank from the sidebar (an untouched one is reused, and
 * one the host dropped because nobody typed in it comes back as a fresh blank).
 * link: a job file this tab edits in place. working: the My Files copy behind
 * that link was made by CROK, so it goes away when the tab closes.
 */
type Pane = {
  id: string;
  name: string;
  docId?: string | null;
  open?: number;
  blank?: boolean;
  link?: JobLink;
  working?: boolean;
};
type Props = { kind: OfficeKind };
type Saved = { panes: Pane[]; active: string };

/** Per user + app, so tabs (and the doc behind each) come back after reload or sign-in. */
function deskKey(userId: string, kind: OfficeKind) {
  return `crok-office-desk:v1:${userId}:${kind}`;
}

function cleanDocId(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" && (value === "new" || OFFICE_DOC_ID.test(value))) return value;
  return undefined;
}

function readDesk(userId: string, kind: OfficeKind, label: string): Saved {
  const fallback: Saved = { panes: [{ id: "1", name: `${label} 1`, docId: null }], active: "1" };
  try {
    const raw = readStored(window.localStorage, deskKey(userId, kind));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Saved>;
    const seen = new Set<string>();
    const panes = (Array.isArray(parsed.panes) ? parsed.panes : [])
      .filter((p): p is Pane => !!p && typeof p.id === "string" && typeof p.name === "string")
      .filter((p) => PANE_IDS.includes(p.id) && !seen.has(p.id) && seen.add(p.id))
      .map((p) => {
        const pane: Pane = { id: p.id, name: p.name.slice(0, 80) || `${label} ${p.id}` };
        const docId = "docId" in p ? cleanDocId(p.docId) : undefined;
        if (docId !== undefined) pane.docId = docId;
        else if ("docId" in p) pane.docId = null;
        // A "new" that never reached the host has no name to keep: reopen as a fresh blank.
        if (pane.docId === "new") pane.docId = null;
        if (p.blank === true && pane.docId) pane.blank = true;
        const link = cleanJobLink(p.link);
        if (link && pane.docId) {
          pane.link = link;
          if (p.working === true) pane.working = true;
        }
        return pane;
      })
      .slice(0, MAX_PANES);
    if (panes.length === 0) return fallback;
    const active = panes.some((p) => p.id === parsed.active) ? String(parsed.active) : (panes[0]?.id ?? "1");
    return { panes, active };
  } catch {
    return fallback;
  }
}

function writeDesk(userId: string, kind: OfficeKind, saved: Saved) {
  try {
    const panes = saved.panes.map(({ id, name, docId, blank, link, working }) => ({
      id,
      name,
      docId: docId === undefined ? undefined : docId,
      blank: blank || undefined,
      link,
      working: working || undefined,
    }));
    window.localStorage.setItem(deskKey(userId, kind), JSON.stringify({ panes, active: saved.active }));
  } catch {
    // Private mode or full storage: tabs just won't persist.
  }
}

export function OfficeDesk({ kind }: Props) {
  const router = useRouter();
  const splitPlace = useSplitPlacement();
  const label = blankOfficeLabel(kind);
  const ext = officeFileType(kind);
  const { user, isPending } = useCurrentUserState();
  const userId = user?.id ?? null;
  const [panes, setPanes] = useState<Pane[]>([{ id: "1", name: `${label} 1`, docId: null }]);
  const [active, setActive] = useState("1");
  const [editing, setEditing] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [closing, setClosing] = useState<Record<string, Closing>>({});
  const [closingPanes, setClosingPanes] = useState<Record<string, true>>({});
  const [, setRefresh] = useState(0);
  const [note, setNote] = useState("");
  const [picking, setPicking] = useState(false);
  const [closeRequests, setCloseRequests] = useState<Record<string, { n: number; then: "empty" | "remove" }>>({});
  /** What each tab's editor is showing right now (from the office host). */
  const opened = useRef<Record<string, OfficeDoc>>({});
  /** Tabs someone typed in since they opened (an untouched blank is reused). */
  const touched = useRef<Record<string, true>>({});
  const arrived = useRef(false);
  // New blank names use the user's CROK time zone (home office, else main office),
  // not the browser clock, which Firefox/LibreWolf privacy settings report as UTC.
  const zoneQuery = useQuery({
    queryKey: ["office", "my-time-zone", userId],
    queryFn: () => myOfficeTimeZone(),
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const zoneSettled = !userId || zoneQuery.isFetched;
  const blankZoneRef = useRef(BLANK_NAME_DEFAULT_TIME_ZONE);
  blankZoneRef.current = zoneQuery.data?.timeZone?.trim() || BLANK_NAME_DEFAULT_TIME_ZONE;
  const newBlankName = () => blankOfficeName(kind, new Date(), blankZoneRef.current);

  // Restore this user's tabs before any editor mounts.
  useEffect(() => {
    if (isPending || !userId) return;
    const saved = readDesk(userId, kind, label);
    setPanes(saved.panes);
    setActive(saved.active);
    setLoadedFor(userId);
  }, [isPending, userId, kind, label]);

  useEffect(() => {
    if (!userId || loadedFor !== userId) return;
    writeDesk(userId, kind, { panes, active });
  }, [userId, loadedFor, kind, panes, active]);

  // After Close, wait for the document server's close-time save before the doc can be reopened
  // (reopening early would load the old copy under a key the save is about to retire).
  useEffect(() => {
    const ids = Object.keys(closing);
    if (ids.length === 0) return;
    let gone = false;
    const timer = window.setInterval(() => {
      void (async () => {
        const done: string[] = [];
        let slow = false;
        for (const id of ids) {
          const c = closing[id];
          if (!c) continue;
          let finished = false;
          try {
            const info = await officeDocInfo(id);
            finished = info === null || (info.saved === true && info.version > c.version);
          } catch {
            // keep waiting
          }
          if (!finished && Date.now() - c.since > CLOSE_WAIT_MS) {
            finished = true;
            slow = true;
          }
          if (finished) done.push(id);
        }
        if (gone || done.length === 0) return;
        setClosing((current) => {
          const next = { ...current };
          for (const id of done) delete next[id];
          return next;
        });
        if (slow) setNote("The office host is still saving a file you closed; give it a moment before reopening.");
        setRefresh((n) => n + 1);
      })();
    }, 2000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [closing]);

  function updatePane(id: string, change: (pane: Pane) => Pane) {
    setPanes((current) => current.map((pane) => (pane.id === id ? change(pane) : pane)));
  }

  function handleDoc(paneId: string, doc: OfficeDoc) {
    opened.current[paneId] = doc;
    if (doc.saved) touched.current[paneId] = true;
    const pane = panes.find((p) => p.id === paneId);
    // Tab from before documents existed: keep its custom tab name by renaming the doc.
    const custom =
      !!pane && pane.docId === undefined && !!pane.name.trim() && pane.name !== doc.name && pane.name !== `${label} ${pane.id}`;
    if (custom && pane) {
      void renameOfficeDoc(doc.id, pane.name).then(
        (next) => {
          const open = opened.current[paneId];
          if (open?.id === next.id) opened.current[paneId] = { ...open, name: next.name };
          setPanes((current) => current.map((p) => (p.docId === next.id ? { ...p, name: next.name } : p)));
        },
        () => undefined,
      );
    }
    updatePane(paneId, (p) => ({ ...p, docId: doc.id, name: custom ? p.name : doc.name }));
  }

  function handleMissing(paneId: string) {
    delete opened.current[paneId];
    delete touched.current[paneId];
    const pane = panes.find((p) => p.id === paneId);
    // A blank nobody typed in is dropped by the office host when its editor goes away.
    // Coming back to it opens a fresh blank, not an empty tab.
    if (pane?.blank && !pane.link && officeHasBlank(kind)) {
      const name = newBlankName();
      updatePane(paneId, (p) => ({ ...p, docId: "new", name, blank: true, open: (p.open ?? 0) + 1 }));
      return;
    }
    updatePane(paneId, (p) => ({ ...p, docId: null, blank: undefined, link: undefined, working: undefined }));
  }

  /** An untouched blank: opened from the sidebar and nobody has typed in it. */
  function untouched(p: { id: string; docId?: string | null }) {
    const pane = panes.find((x) => x.id === p.id);
    if (!pane?.blank || pane.link || touched.current[p.id]) return false;
    if (pane.docId === "new") return true;
    return opened.current[p.id]?.saved === false;
  }

  /** Sidebar click (or first arrival): a blank file in a tab, right away. */
  function openBlank() {
    if (!officeHasBlank(kind)) {
      setPicking(true);
      return;
    }
    const target = blankTarget(panes, active, MAX_PANES, PANE_IDS, untouched);
    if (!target) {
      setNote(`All ${MAX_PANES} tabs hold files. Close one to start a blank ${label.toLowerCase()}.`);
      return;
    }
    setNote("");
    const existing = panes.find((p) => p.id === target.pane);
    if (existing && (existing.docId === "new" || untouched(existing))) {
      setActive(existing.id);
      return;
    }
    const name = newBlankName();
    markOfficeOpenClick("new");
    delete touched.current[target.pane];
    if (target.add) {
      setPanes((current) => [...current, { id: target.pane, name, docId: "new", open: 1, blank: true }]);
    } else {
      updatePane(target.pane, (p) => ({ id: p.id, name, docId: "new", open: (p.open ?? 0) + 1, blank: true }));
    }
    setActive(target.pane);
  }
  const openBlankRef = useRef(openBlank);
  openBlankRef.current = openBlank;

  /** Open a file picked in the CROK file picker: My files directly, a job file through a working copy. */
  async function openPicked(file: PickedFile) {
    let docId: string;
    let name: string;
    let link: JobLink | undefined;
    let working = false;
    if (file.source === "mine") {
      const already = panes.find((p) => p.docId === file.id);
      if (already) {
        setActive(already.id);
        setPicking(false);
        rememberRecent(userId, file);
        return;
      }
      docId = file.id;
      name = file.name;
    } else {
      if (file.heldBy) throw new Error(`Checked out by ${file.heldBy}. Ask them to check it in first.`);
      const already = panes.find((p) => p.link?.fileId === file.fileId);
      if (already) {
        setActive(already.id);
        setPicking(false);
        return;
      }
      const rights = await import("@/lib/job-explorer").then((m) => m.jobFilesRights());
      const copy = await copyJobFileForEditing(file.fileId);
      docId = copy.id;
      name = copy.name;
      working = true;
      link = {
        fileId: file.fileId,
        jobId: file.jobId,
        number: file.number,
        folder: file.folder,
        folderId: file.folderId,
        filename: file.filename,
        readOnly: rights.edit ? undefined : true,
      };
    }
    const target = blankTarget(panes, active, MAX_PANES, PANE_IDS, untouched);
    if (!target) throw new Error(`All ${MAX_PANES} tabs hold files. Close one first.`);
    markOfficeOpenClick(docId);
    delete touched.current[target.pane];
    const next: Pane = { id: target.pane, name, docId, open: 1, link, working: working || undefined };
    if (target.add) setPanes((current) => [...current, next]);
    else updatePane(target.pane, (p) => ({ ...next, open: (p.open ?? 0) + 1 }));
    setActive(target.pane);
    setPicking(false);
    setNote("");
    rememberRecent(userId, file);
  }

  /**
   * The last file closed: leave the editor for the screen that was open before it
   * (or the home). In a split pane the pane has its own ×, so the tab only empties.
   */
  function leaveEditor() {
    if (splitPlace.embedded || splitPlace.splitOn) return false;
    const target = officeCloseTarget(readOfficeReturn());
    // Replace, so Back does not return to the closed editor (and its ?new=).
    router.history.replace(target);
    return true;
  }
  const leaveEditorRef = useRef(leaveEditor);
  leaveEditorRef.current = leaveEditor;

  /** Save (if anything changed), close the editor, and empty the tab (or drop it). */
  async function closeDoc(paneId: string, then: "picker" | "remove", opts: { pushed?: boolean } = {}) {
    const doc = opened.current[paneId];
    const pane = panes.find((p) => p.id === paneId);
    if (closingPanes[paneId]) return;
    // The My Files copy behind a job file goes once the job has the last changes.
    const dropWorking = Boolean(pane?.working && pane.link && (opts.pushed || pane.link.readOnly) && doc);
    if (doc) {
      setClosingPanes((c) => ({ ...c, [paneId]: true }));
      // Ask for a save now; the document server also saves ~10 s after the editor goes away.
      await Promise.race([
        forceSaveOfficeDoc(doc.id).catch(() => null),
        new Promise((resolve) => window.setTimeout(resolve, 4000)),
      ]);
      const stillOpenElsewhere = panes.some((p) => p.id !== paneId && p.docId === doc.id);
      if (!stillOpenElsewhere) {
        setClosing((c) => ({ ...c, [doc.id]: { version: doc.version, since: Date.now(), name: pane?.name ?? doc.name } }));
      }
      setClosingPanes((c) => {
        const next = { ...c };
        delete next[paneId];
        return next;
      });
    }
    delete opened.current[paneId];
    delete touched.current[paneId];
    if (dropWorking && doc) {
      void deleteOfficeDoc(doc.id).catch(() => setNote("The job has your changes; the copy in My files / Office/Job copies could not be removed."));
    }
    // The last file: go back to the prior screen. The tab is reset to empty, so a
    // later visit (or the kept-alive desk) never shows the "No file" placeholder.
    const lastFile = then === "remove" && closeOutcome(panes.length) === "leave";
    if (lastFile && leaveEditorRef.current()) then = "picker";
    if (then === "remove") {
      setPanes((current) => {
        if (current.length === 1) return current;
        const next = current.filter((p) => p.id !== paneId);
        if (paneId === active) setActive(next[next.length - 1]?.id ?? next[0].id);
        return next;
      });
    } else {
      updatePane(paneId, (p) => ({ ...p, docId: null, blank: undefined, link: undefined, working: undefined }));
    }
  }

  /** × on a tab: an open editor closes itself (a job file saves first); an empty tab just goes. */
  function requestClose(paneId: string) {
    const pane = panes.find((p) => p.id === paneId);
    if (!pane || pane.docId === null || !opened.current[paneId]) {
      // An empty tab (for example after cancelling the PDF picker): × leaves the editor.
      if (closeOutcome(panes.length) === "leave" && leaveEditorRef.current()) return;
      void closeDoc(paneId, tabCloseThen(panes.length) === "remove" ? "remove" : "picker");
      return;
    }
    setCloseRequests((c) => ({ ...c, [paneId]: { n: (c[paneId]?.n ?? 0) + 1, then: "remove" } }));
  }

  function openIn(paneId: string, docId: string, name: string) {
    setNote("");
    updatePane(paneId, (pane) => ({ ...pane, docId, name, open: (pane.open ?? 0) + 1 }));
  }

  /** + : another blank in a new tab (PDF: the picker). */
  function openAnother() {
    if (!officeHasBlank(kind)) {
      setPicking(true);
      return;
    }
    const id = PANE_IDS.find((candidate) => !panes.some((pane) => pane.id === candidate));
    if (panes.length >= MAX_PANES || !id) return;
    const name = newBlankName();
    markOfficeOpenClick("new");
    setPanes((current) => [...current, { id, name, docId: "new", open: 1, blank: true }]);
    setActive(id);
  }

  function rename(id: string, name: string) {
    setEditing(null);
    const parsed = officeBaseName(name, ext);
    if (!parsed.ok) {
      setNote(parsed.error);
      return;
    }
    const pane = panes.find((p) => p.id === id);
    if (!pane || parsed.name === pane.name) return;
    updatePane(id, (p) => ({ ...p, name: parsed.name }));
    const docId = pane.docId;
    if (docId && OFFICE_DOC_ID.test(docId)) {
      renameOfficeDoc(docId, parsed.name).then(
        (doc) => {
          setPanes((current) => current.map((p) => (p.docId === doc.id ? { ...p, name: doc.name } : p)));
          for (const [paneId, open] of Object.entries(opened.current)) {
            if (open.id === doc.id) opened.current[paneId] = { ...open, name: doc.name };
          }
          setRefresh((n) => n + 1);
        },
        () => setNote("Could not rename the file on the office host; the tab name is only local."),
      );
    }
  }

  /** File → Rename… in the editor already renamed the file on the office host; the tab follows. */
  function renamedFromEditor(paneId: string, name: string) {
    const pane = panes.find((p) => p.id === paneId);
    const docId = pane?.docId;
    if (docId) {
      for (const [other, open] of Object.entries(opened.current)) {
        if (open.id === docId && other !== paneId) opened.current[other] = { ...open, name };
      }
    }
    setPanes((current) =>
      current.map((p) => (p.id === paneId || (docId && p.docId === docId) ? { ...p, name, blank: undefined } : p)),
    );
    setRefresh((n) => n + 1);
  }

  /** Open a file chosen in My Files: its tab if already open, else an empty tab, else a new one. */
  function openFromFiles(docId: string, name: string) {
    const already = panes.find((p) => p.docId === docId);
    if (already) {
      setActive(already.id);
      return;
    }
    const empty = panes.find((p) => p.docId === null);
    if (empty) {
      openIn(empty.id, docId, name);
      setActive(empty.id);
      return;
    }
    const id = PANE_IDS.find((candidate) => !panes.some((pane) => pane.id === candidate));
    if (panes.length >= MAX_PANES || !id) {
      setNote(`All ${MAX_PANES} tabs are in use. Close one, then open "${name}" from My Files again.`);
      return;
    }
    setNote("");
    setPanes((current) => [...current, { id, name, docId, open: 1 }]);
    setActive(id);
  }
  const openFromFilesRef = useRef(openFromFiles);
  openFromFilesRef.current = openFromFiles;

  /** Save as renamed or moved this tab's file, or linked it to (or off) a job file. */
  function savedAs(paneId: string, change: { doc?: OfficeDoc; link?: JobLink | null }) {
    if (change.doc) opened.current[paneId] = { ...opened.current[paneId], ...change.doc };
    updatePane(paneId, (p) => {
      const next: Pane = { ...p };
      if (change.doc) next.name = change.doc.name;
      if (change.link === null) {
        next.link = undefined;
        next.working = undefined;
      } else if (change.link) {
        next.link = change.link;
      }
      // Named or saved somewhere on purpose: no longer a throwaway blank.
      next.blank = undefined;
      return next;
    });
    touched.current[paneId] = true;
    setRefresh((n) => n + 1);
  }

  const ready = !isPending && (!userId || loadedFor === userId);

  // Requests from My Files (S-420) and the sidebar, once this user's tabs are restored.
  useEffect(() => {
    if (!ready || !zoneSettled) return;
    const take = () => {
      const r = takeOfficeOpen(kind);
      if (r) {
        openFromFilesRef.current(r.docId, r.name);
        arrived.current = true;
        return;
      }
      const intent = takeOfficeIntent(kind);
      if (intent) {
        arrived.current = true;
        if (intent.intent === "new") openBlankRef.current();
        else setPicking(true);
        return;
      }
      if (!arrived.current) {
        // First time this editor opens in this browser tab, with no file in any tab.
        arrived.current = true;
        if (arrivalWantsBlankRef.current()) openBlankRef.current();
        else if (!officeHasBlank(kind) && panesRef.current.every((p) => p.docId === null)) setPicking(true);
      }
    };
    take();
    return onOfficeOpen(take);
  }, [ready, kind, zoneSettled]);
  const panesRef = useRef(panes);
  panesRef.current = panes;

  // A tab that becomes active was hidden (kept at full size, invisible). Ask its
  // editor to redraw the whole sheet, so headers dropped while hidden come back.
  const panesBoxRef = useRef<HTMLDivElement | null>(null);
  const shownPane = useRef<string | null>(null);
  useEffect(() => {
    const before = shownPane.current;
    shownPane.current = active;
    if (before === null || before === active) return;
    const pane = panesBoxRef.current?.querySelector<HTMLElement>(`[data-office-pane="${CSS.escape(active)}"]`);
    if (!pane) return;
    return scheduleOfficeRepaint(pane);
  }, [active]);
  const arrivalWantsBlankRef = useRef(() => arrivalWantsBlank(kind, panesRef.current));

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${PHONE_TAPS}`}>
      <div className="flex shrink-0 items-end gap-1 border-b border-border px-3 pt-2 max-sm:overflow-x-auto sm:px-4" data-help="office-tabs">
        {panes.map((pane) => {
          const on = pane.id === active;
          const empty = pane.docId === null;
          return (
            <div
              key={pane.id}
              className={
                on
                  ? "flex h-8 items-center gap-1.5 rounded-t-sm border border-b-0 border-border bg-surface pl-3 pr-1.5 text-xs max-sm:h-10 max-sm:shrink-0"
                  : "flex h-8 items-center gap-1.5 rounded-t-sm border border-transparent pl-3 pr-1.5 text-xs text-muted max-sm:h-10 max-sm:shrink-0"
              }
              title={officeTabTip(pane.link, empty)}
            >
              {editing === pane.id ? (
                <input
                  autoFocus
                  className="h-6 w-28 bg-transparent text-xs outline-none"
                  defaultValue={pane.name}
                  aria-label="File name"
                  onBlur={(event) => rename(pane.id, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") rename(pane.id, event.currentTarget.value);
                    if (event.key === "Escape") setEditing(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="max-w-[12rem] truncate text-left"
                  data-help={on ? "office-name" : undefined}
                  title={empty ? undefined : "Double-click to rename"}
                  onClick={() => setActive(pane.id)}
                  onDoubleClick={() => {
                    if (!empty) setEditing(pane.id);
                  }}
                >
                  {empty ? "No file" : pane.name}
                </button>
              )}
              {empty ? null : <span className="text-[10px] uppercase tracking-wide text-muted">.{ext}</span>}
              {pane.link ? (
                <span className="text-[10px] text-muted" title={`Job ${pane.link.number} / ${pane.link.folder}`}>
                  job {pane.link.number}
                </span>
              ) : null}
              {closingPanes[pane.id] ? <span className="text-[10px] text-muted">Saving…</span> : null}
              <button
                type="button"
                className="-mr-1 flex h-5 w-5 items-center justify-center rounded-sm text-sm leading-none text-muted hover:bg-raised hover:text-fg"
                data-testid="office-tab-close"
                aria-label={empty ? "Close this tab" : `Close ${pane.name}`}
                title={
                  empty
                    ? "Close this tab"
                    : panes.length > 1
                      ? "Close this tab. The file is saved."
                      : "Close this file. It is saved, and the tab is ready for a new one."
                }
                onClick={() => requestClose(pane.id)}
              >
                ×
              </button>
            </div>
          );
        })}
        {officeHasBlank(kind) ? (
          <button
            type="button"
            className="mb-1 ml-auto flex h-8 items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 text-xs max-sm:shrink-0"
            data-help="office-open"
            data-testid="office-tab-open"
            onClick={() => setPicking(true)}
            title="Open a file from My files, Jobs or Recent"
          >
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
            Open…
          </button>
        ) : null}
        <button
          type="button"
          className={
            officeHasBlank(kind)
              ? "mb-1 h-8 rounded-sm border border-border bg-surface px-3 text-xs disabled:opacity-50 max-sm:shrink-0"
              : "mb-1 ml-auto h-8 rounded-sm border border-border bg-surface px-3 text-xs disabled:opacity-50 max-sm:shrink-0"
          }
          data-help="office-another"
          disabled={officeHasBlank(kind) && panes.length >= MAX_PANES}
          onClick={openAnother}
          title={officeHasBlank(kind) ? `A blank ${label.toLowerCase()} in a new tab` : "Open a PDF"}
        >
          {officeHasBlank(kind) ? `New ${label.toLowerCase()}` : "Open…"}
        </button>
        <button
          type="button"
          className="mb-1 h-8 w-8 rounded-sm max-sm:shrink-0 border border-border bg-surface text-xs"
          aria-label="Help with this screen"
          title="Help"
          data-testid="office-help"
          onClick={() => openCrokHelp("menu")}
        >
          ?
        </button>
      </div>
      {note ? <p className="px-3 pt-2 text-xs text-muted sm:px-4">{note}</p> : null}
      <div ref={panesBoxRef} className="relative min-h-0 flex-1">
        {ready ? (
          panes.map((pane) => (
            // Inactive tabs stay laid out at full size and are only invisible, so
            // the editor canvas inside never drops to zero size.
            <div
              key={pane.id}
              data-office-pane={pane.id}
              className={
                pane.id === active
                  ? "absolute inset-0 flex min-h-0 flex-col"
                  : "absolute inset-0 flex min-h-0 flex-col invisible pointer-events-none"
              }
              aria-hidden={pane.id === active ? undefined : true}
              inert={pane.id === active ? undefined : true}
            >
              {pane.docId === null ? (
                <OfficeEmpty
                  label={label}
                  hasBlank={officeHasBlank(kind)}
                  onNew={() => {
                    const name = newBlankName();
                    markOfficeOpenClick("new");
                    updatePane(pane.id, (p) => ({ id: p.id, name, docId: "new", open: (p.open ?? 0) + 1, blank: true }));
                  }}
                  onOpen={() => setPicking(true)}
                />
              ) : (
                <OfficeHost
                  key={`${pane.id}:${pane.open ?? 0}`}
                  kind={kind}
                  pane={pane.id}
                  docId={pane.docId ?? "slot"}
                  docName={pane.docId && OFFICE_DOC_ID.test(pane.docId) ? pane.name : undefined}
                  newName={pane.docId === "new" ? pane.name : undefined}
                  link={pane.link ?? null}
                  closeRequest={closeRequests[pane.id]}
                  onDoc={(doc) => handleDoc(pane.id, doc)}
                  onMissing={() => handleMissing(pane.id)}
                  onClose={(_doc, opts) => void closeDoc(pane.id, opts.then === "remove" ? "remove" : "picker", opts)}
                  onRenamed={(name) => renamedFromEditor(pane.id, name)}
                  onSavedAs={(change) => savedAs(pane.id, change)}
                  onTouched={() => {
                    touched.current[pane.id] = true;
                  }}
                />
              )}
            </div>
          ))
        ) : (
          <p className="px-3 py-2 text-sm text-muted sm:px-4">Opening {label}…</p>
        )}
      </div>
      {picking ? (
        <CrokFilePicker mode="open" kind={kind} userId={userId} onClose={() => setPicking(false)} onOpen={openPicked} />
      ) : null}
    </div>
  );
}

/** A tab with no file: start a blank one or open one. No file list here; Open shows the picker. */
function OfficeEmpty({ label, hasBlank, onNew, onOpen }: { label: string; hasBlank: boolean; onNew: () => void; onOpen: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 items-start gap-2 px-3 py-4 sm:px-4" data-testid="office-empty">
      {hasBlank ? (
        <button type="button" className="h-8 rounded-sm bg-primary px-3 text-xs font-medium text-primary-fg" data-help="office-new" onClick={onNew}>
          New {label.toLowerCase()}
        </button>
      ) : null}
      <button
        type="button"
        className={
          hasBlank
            ? "h-8 rounded-sm border border-border bg-surface px-3 text-xs"
            : "h-8 rounded-sm bg-primary px-3 text-xs font-medium text-primary-fg"
        }
        data-help="office-open"
        onClick={onOpen}
      >
        Open…
      </button>
    </div>
  );
}
