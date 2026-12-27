import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LabGpuNotice } from "@/components/lab-gpu-notice";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { useAssistant } from "@/components/assistant-panel";
import { CrokKettle, type KettleFace } from "@/components/crok-kettle";
import { KettleWiki } from "@/components/kettle-wiki";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { listHelpSeen, markHelpSeen, type HelpSeen } from "@/lib/assistant";
import { cn } from "@/lib/cn";
import { HELP_MODE_HINT, HELP_MODE_LABEL, HELP_MODES, type HelpMode } from "@/lib/help/help-mode";
import { SLEEPY_AFTER_MS, kettleMotionEnabled, resolveKettleFace } from "@/lib/kettle-life";
import { CROKPIT_LOCKED_HELP, helpFor } from "@/lib/help/screen-help";
import { canReadOrgChart } from "@/lib/org-chart-core";
import { isItAdminRole } from "@/lib/storage-volume-jobs-core";
import { myAccess } from "@/lib/access";
import type { HelpBody, HelpStep } from "@/lib/help/screen-help-types";
import { dropStep, nextLabel, planSettled, planTour, stepBack, stepForward, stepLabel, tourFinished, type TourDirection } from "@/lib/help/tour-plan";
import type { AppScreen } from "@/lib/screens";

const FALLBACK_NOTE = "The local model is off. These written hints stay.";

/** Any component can open the helper panel (the office editors' "?" button does). */
export const OPEN_HELP_EVENT = "crok-help:open";
export function openCrokHelp(view: "menu" | "tour" = "menu") {
  window.dispatchEvent(new CustomEvent(OPEN_HELP_EVENT, { detail: view }));
}

/** Manufacturing desks keep the first-visit bubble off the work. The ? button still opens help. */
const QUIET_FIRST_VISIT = new Set(["manufacture", "receiving", "shipping", "purchasing"]);

/** The same ? the office editors use. Opens the helper menu. */
export function DeskHelpButton({ testId }: { testId: string }) {
  return (
    <button
      type="button"
      className="ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm border border-border bg-surface text-xs text-muted hover:text-fg"
      aria-label="Help"
      title="Help"
      data-testid={testId}
      onClick={() => openCrokHelp("menu")}
    >
      ?
    </button>
  );
}

/** Screens where a floating kettle would sit on top of a full-screen editor. */
const EDITOR_SCREENS = new Set(["apps-spreadsheet", "apps-document", "apps-slides", "apps-pdf"]);

const SEEN_KEY = "crok.help.seen.v1";
const SEEN_QUERY = ["help-seen"] as const;

type View = "closed" | "menu" | "greet" | "tour";
type Rect = { top: number; left: number; width: number; height: number };

function readLocalSeen(): Record<string, HelpSeen> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    return raw ? (JSON.parse(raw) as Record<string, HelpSeen>) : {};
  } catch {
    return {};
  }
}

function useMedia(query: string) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const apply = () => setOn(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [query]);
  return on;
}

function visible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.getClientRects().length === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/**
 * The element that actually has a box. A wrapper with `display: contents` (the Upload button's anchor)
 * has no box of its own, so it counts as hidden and the step would be skipped. Point at its first child.
 */
function boxOf(el: Element): Element {
  if (el instanceof HTMLElement && getComputedStyle(el).display === "contents" && el.firstElementChild) return boxOf(el.firstElementChild);
  return el;
}

function find(selector: string): HTMLElement | null {
  const all = Array.from(document.querySelectorAll(selector)).map(boxOf);
  return (all.find(visible) as HTMLElement | undefined) ?? null;
}

function rectOf(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/**
 * The crok helper: the kettle in the bottom-left corner, its menu, the Noob
 * greeting and walkthrough, field hints and context nudges. Placement: bottom
 * left, so the S-### tag (bottom right) and Diagnostics (top right) stay clear.
 */
export function CrokHelper({ screen, search, hidden }: { screen: AppScreen | undefined; search: string; hidden?: boolean }) {
  const { user } = useCurrentUserState();
  const a = useAssistant();
  const qc = useQueryClient();
  const pane = useMemo(() => {
    const sp = new URLSearchParams(search.replace(/^\?/, ""));
    const named = sp.get("pane") ?? sp.get("tab") ?? undefined;
    if ((!named || named === "people") && sp.get("section") === "record") return "employees";
    if ((!named || named === "people") && sp.get("section") === "org") return "org";
    return named;
  }, [search]);
  // CROKPIT is owner-only: a non-owner sees just the locked notice, so the helper must not
  // describe the owner's controls. Say nothing until access is known.
  const onCrok = screen?.id === "crok";
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess(), staleTime: 30_000, enabled: onCrok });
  const entry = !screen
    ? null
    : onCrok
      ? accessQ.isPending
        ? null
        : accessQ.data?.canEnterCrokpit ||
            (isItAdminRole({ role: accessQ.data?.role }) && pane === "modules") ||
            (pane === "org" &&
              accessQ.data != null &&
              canReadOrgChart({
                role: accessQ.data.role,
                isOwner: accessQ.data.isOwner,
                isDeveloper: accessQ.data.isDeveloper,
                employeeId: accessQ.data.employeeId,
              }))
          ? helpFor(screen.id, pane)
          : { key: "crok:locked", body: CROKPIT_LOCKED_HELP }
      : helpFor(screen.id, pane);
  const key = entry?.key ?? "";
  const help: HelpBody | null = entry?.body ?? null;
  const editor = Boolean(screen && EDITOR_SCREENS.has(screen.id));
  const mode: HelpMode = a.mode;

  const mobileBelow = help?.mobileBelow ?? 640;
  const isMobile = useMedia(`(max-width: ${mobileBelow - 1}px)`);
  const isPhone = useMedia("(max-width: 639px)");
  const reduced = useMedia("(prefers-reduced-motion: reduce)");

  const [view, setView] = useState<View>("closed");
  const [step, setStep] = useState(0);
  /** The steps this tour will walk, fixed when it starts (null while the targets are still being looked for). */
  const [plan, setPlan] = useState<HelpStep[] | null>(null);
  const directionRef = useRef<TourDirection>("forward");
  const [face, setFace] = useState<KettleFace>("idle");
  const [say, setSay] = useState("");
  const [rect, setRect] = useState<Rect | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [typing, setTyping] = useState(false);
  const [hint, setHint] = useState<{ text: string; rect: Rect } | null>(null);
  const [showOther, setShowOther] = useState(false);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const kettleRef = useRef<HTMLButtonElement>(null);
  const hintsShown = useRef(new Set<string>());
  const shownSteps = useRef(0);
  const [found, setFound] = useState(false);
  const [asleep, setAsleep] = useState(false);
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState("");
  const [asked, setAsked] = useState("");
  const [askNote, setAskNote] = useState("");
  const [askDraft, setAskDraft] = useState("");
  const [confirmBackup, setConfirmBackup] = useState(false);
  const askedRef = useRef("");
  const asleepRef = useRef(false);
  const titleId = useId();

  // ---- per-screen memory (server, mirrored in localStorage to avoid a flash) ----
  const seenQ = useQuery({ queryKey: SEEN_QUERY, queryFn: () => listHelpSeen(), enabled: Boolean(user), staleTime: 60_000 });
  const readyQ = useQuery({
    queryKey: ["helper-ready"],
    queryFn: () => import("@/lib/helper-brain").then((mod) => mod.getHelperReady()),
    enabled: view === "menu" && Boolean(user) && mode !== "off",
    staleTime: 30_000,
  });
  const [localSeen, setLocalSeen] = useState<Record<string, HelpSeen>>({});
  useEffect(() => setLocalSeen(readLocalSeen()), []);
  const seenAll = { ...localSeen, ...(seenQ.data ?? {}) };
  const seen: HelpSeen = seenAll[key] ?? { greeted: 0, tour: 0, hidden: false };
  const mark = useMutation({
    mutationFn: (p: { greeted?: number; tour?: number; hidden?: boolean }) => markHelpSeen({ data: { screenId: key, ...p } }),
    onMutate: (p) => {
      const cur = seenAll[key] ?? { greeted: 0, tour: 0, hidden: false };
      const next: HelpSeen = {
        greeted: Math.max(cur.greeted, p.greeted ?? 0),
        tour: Math.max(cur.tour, p.tour ?? 0),
        hidden: p.hidden ?? cur.hidden,
      };
      qc.setQueryData<Record<string, HelpSeen>>(SEEN_QUERY, (old) => ({ ...(old ?? {}), [key]: next }));
      const local = { ...readLocalSeen(), [key]: next };
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify(local));
      } catch {
        /* private mode */
      }
      setLocalSeen(local);
    },
  });

  // ---- steps for this device ----
  const steps: HelpStep[] = useMemo(() => {
    if (!help) return [];
    return help.noob.steps.filter((s) => {
      const d = s.device ?? "any";
      return d === "any" || (d === "mobile" ? isMobile : !isMobile);
    });
  }, [help, isMobile]);
  const current = view === "tour" ? plan?.[step] : undefined;

  // Reset when the screen (or pane) changes.
  useEffect(() => {
    setView("closed");
    setStep(0);
    setPlan(null);
    setFace("idle");
    setHint(null);
    setShowOther(false);
  }, [key]);

  // ---- Noob greeting on a first visit (once per screen and content version) ----
  const dataReady = !user || seenQ.isFetched;
  useEffect(() => {
    if (!help || !dataReady || hidden || mode !== "noob" || help.pending || editor) return;
    if (screen && QUIET_FIRST_VISIT.has(screen.id)) return;
    if (seen.hidden || seen.greeted >= help.version) return;
    const t = window.setTimeout(() => setView((v) => (v === "closed" ? "greet" : v)), 700);
    return () => window.clearTimeout(t);
  }, [key, help, dataReady, hidden, mode, seen.hidden, seen.greeted, editor, screen]);

  // ---- open requests from elsewhere ----
  useEffect(() => {
    const onOpen = (e: Event) => {
      const want = (e as CustomEvent<"menu" | "tour">).detail;
      if (want === "tour" && steps.length) beginTour();
      else setView("menu");
    };
    window.addEventListener(OPEN_HELP_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_HELP_EVENT, onOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps.length]);

  // ---- phones: hide the kettle while typing (keyboard up) ----
  // The corner stays in normal flow. Hiding it with visibility (not by
  // unmounting) keeps its height, so blur does not scroll the page under a tap.
  useEffect(() => {
    if (!isPhone) {
      setTyping(false);
      return;
    }
    const isField = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.matches("input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true]"));
    const onIn = (e: FocusEvent) => setTyping(isField(e.target));
    const onOut = () => window.setTimeout(() => setTyping(isField(document.activeElement)), 0);
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, [isPhone]);

  // ---- Noob field hints: the first time a hinted field gets focus ----
  useEffect(() => {
    const fields = help?.noob.fields;
    if (!fields || mode !== "noob" || view === "tour" || hidden) return;
    let timer = 0;
    const onIn = (e: FocusEvent) => {
      const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-help]") : null;
      const id = el?.dataset.help;
      if (!el || !id || !fields[id] || hintsShown.current.has(`${key}:${id}`)) return;
      hintsShown.current.add(`${key}:${id}`);
      setHint({ text: fields[id], rect: rectOf(el) });
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHint(null), 7000);
    };
    const onOut = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHint(null), 1200);
    };
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, [help, mode, view, hidden, key]);

  const endTour = useCallback(
    (finished: boolean) => {
      setView("closed");
      setRect(null);
      setWaiting(false);
      if (help) mark.mutate({ tour: help.version, greeted: help.version });
      const showedSomething = shownSteps.current > 0;
      shownSteps.current = 0;
      if (finished && !showedSomething) {
        // Every target was missing (role-gated or empty screen): don't pretend we showed anything.
        setFace("confused");
        setSay("Nothing to point at on this screen right now.");
        window.setTimeout(() => {
          setFace("idle");
          setSay("");
        }, 2600);
      } else if (finished) {
        setFace("celebrate");
        setSay(help?.noob.done || "Nice work!");
        window.setTimeout(() => {
          setFace("idle");
          setSay("");
        }, 2200);
      }
      window.setTimeout(() => kettleRef.current?.focus({ preventScroll: true }), 0);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [help, key],
  );

  /** Start "Show me how" at step 1, whatever screen state or earlier tour came before. */
  function beginTour() {
    shownSteps.current = 0;
    directionRef.current = "forward";
    setStep(0);
    setPlan(null);
    setView(steps.length ? "tour" : "closed");
  }

  // Next and Back only move the index inside the plan. Running past the last step ends the tour (effect below).
  const goNext = useCallback(() => {
    directionRef.current = "forward";
    setStep((i) => stepForward(i));
  }, []);
  const goBack = useCallback(() => {
    directionRef.current = "back";
    setStep((i) => stepBack(i));
  }, []);

  // Plan the tour: look for every target for a moment (a list may still be loading), then freeze
  // the steps that are on screen. "Step N of M" counts that plan.
  useEffect(() => {
    if (view !== "tour" || plan) return;
    let tries = 0;
    let timer = 0;
    const look = () => {
      tries += 1;
      if (planSettled(steps, (sel) => Boolean(find(sel))) || tries >= 10) {
        const next = planTour(steps, (sel) => Boolean(find(sel)));
        setStep(0);
        if (next.length) setPlan(next);
        else endTour(true);
        return;
      }
      timer = window.setTimeout(look, 150);
    };
    look();
    return () => window.clearTimeout(timer);
  }, [view, plan, steps, endTour]);

  // Past the last step: the tour is done.
  useEffect(() => {
    if (view === "tour" && plan && tourFinished(plan, step)) endTour(true);
  }, [view, plan, step, endTour]);

  // ---- walkthrough: find the target, wait for it, follow it, advance on action ----
  useEffect(() => {
    if (view !== "tour" || !current) return;
    let cancelled = false;
    let poll = 0;
    let tries = 0;
    let target: HTMLElement | null = null;
    let detach = () => {};
    const dropCurrent = () => {
      if (!plan) return;
      const dropped = dropStep(plan, step, directionRef.current);
      setPlan(dropped.plan);
      setStep(dropped.index);
    };
    // Speak only once the target is on screen, so a missing control is never described.
    setFound(false);
    setSay("");

    const follow = () => {
      if (target && visible(target)) setRect(rectOf(target));
    };
    const attach = (el: HTMLElement) => {
      target = el;
      shownSteps.current += 1;
      setFound(true);
      setFace(current.kettle === "celebrate" ? "celebrate" : "point");
      setSay(current.text);
      setWaiting(false);
      el.scrollIntoView({ block: isPhone ? "start" : "center", behavior: reduced ? "auto" : "smooth" });
      if (isPhone) window.setTimeout(() => window.scrollBy({ top: -72, behavior: "auto" }), reduced ? 0 : 350);
      window.setTimeout(follow, reduced ? 0 : 400);
      follow();
      if (current.advanceOn) {
        const ev = current.advanceOn;
        const onAct = () => window.setTimeout(goNext, ev === "click" ? 150 : 600);
        el.addEventListener(ev, onAct, { once: true, capture: true });
        detach = () => el.removeEventListener(ev, onAct, { capture: true });
      }
      window.setTimeout(() => bubbleRef.current?.focus({ preventScroll: true }), 50);
    };
    const look = () => {
      if (cancelled) return;
      const ready = !current.waitFor || Boolean(find(current.waitFor));
      const el = ready ? find(current.target) : null;
      if (el) {
        attach(el);
        return;
      }
      tries += 1;
      if (current.waitFor && !ready) {
        setWaiting(true);
        setFace("steam");
        if (tries < 200) poll = window.setTimeout(look, 150);
        else dropCurrent();
        return;
      }
      if (tries < 10) poll = window.setTimeout(look, 150);
      else dropCurrent(); // target left the screen after the tour was planned: drop it, keep going the same way
    };
    look();
    const onMove = () => follow();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    const tick = window.setInterval(follow, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(poll);
      window.clearInterval(tick);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      detach();
    };
      // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, current, isPhone, reduced, goNext]);

  // Idle long enough, with motion on, and the kettle gets sleepy. Pointer and
  // keyboard wake it. A hidden tab pauses the clock so time away does not count.
  useEffect(() => {
    const motion = kettleMotionEnabled({ animate: a.animate, reduced, hidden: false });
    if (!motion) {
      asleepRef.current = false;
      setAsleep(false);
      return;
    }
    let timer = 0;
    let remaining = SLEEPY_AFTER_MS;
    let started = Date.now();
    const clear = () => window.clearTimeout(timer);
    const arm = (ms: number) => {
      clear();
      remaining = ms;
      started = Date.now();
      timer = window.setTimeout(() => {
        asleepRef.current = true;
        setAsleep(true);
      }, ms);
    };
    const wake = () => {
      if (document.hidden) return;
      if (asleepRef.current) {
        asleepRef.current = false;
        setAsleep(false);
      }
      arm(SLEEPY_AFTER_MS);
    };
    const onVis = () => {
      if (document.hidden) {
        remaining = Math.max(0, remaining - (Date.now() - started));
        clear();
        return;
      }
      arm(remaining);
    };
    arm(SLEEPY_AFTER_MS);
    window.addEventListener("pointermove", wake, { passive: true });
    window.addEventListener("pointerdown", wake, { passive: true });
    window.addEventListener("keydown", wake);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clear();
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [a.animate, reduced]);

  // Esc closes whatever is open.
  useEffect(() => {
    if (view === "closed") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (view === "tour") endTour(false);
      else if (view === "greet") {
        if (help) mark.mutate({ greeted: help.version });
        setView("closed");
      } else setView("closed");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, endTour, help]);

  // Phones: keep the last tap targets scrollable clear of the kettle.
  const floating = Boolean(help) && !hidden && !editor;
  const cornerRef = useRef<HTMLDivElement>(null);
  const nudge = view === "closed" && !say ? a.message : "";
  const pill = say || nudge;
  // Desktop lists fill the screen. Measure the kettle and the corner speech
  // bubble so the last row scrolls clear of both.
  useEffect(() => {
    const root = document.documentElement;
    if (isPhone) {
      root.style.removeProperty("--crok-helper-space");
      return;
    }
    const apply = () => {
      const nodes = [
        cornerRef.current,
        ...document.querySelectorAll(".crok-bubble-corner"),
      ].filter((el): el is HTMLElement => el instanceof HTMLElement);
      if (!nodes.length) {
        root.style.removeProperty("--crok-helper-space");
        return;
      }
      const top = Math.min(...nodes.map((el) => el.getBoundingClientRect().top));
      root.style.setProperty("--crok-helper-space", `${Math.ceil(window.innerHeight - top + 16)}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    if (cornerRef.current) observer.observe(cornerRef.current);
    document.querySelectorAll(".crok-bubble-corner").forEach((el) => observer.observe(el));
    window.addEventListener("resize", apply);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", apply);
      root.style.removeProperty("--crok-helper-space");
    };
  }, [isPhone, pill, mode, view, hidden, editor, help]);
  useEffect(() => {
    const root = document.documentElement;
    if (floating) root.dataset.crokHelper = mode;
    else delete root.dataset.crokHelper;
    return () => {
      delete root.dataset.crokHelper;
    };
  }, [floating, mode]);

  // Expert: opening the menu shows What's new, so the dot on the kettle has done its job.
  const hasWhatsNew = Boolean(help?.expert.whatsNew?.some((w) => w.version >= help.version));
  useEffect(() => {
    if (view !== "menu" || mode !== "expert" || !help || !hasWhatsNew || seen.greeted >= help.version) return;
    mark.mutate({ greeted: help.version });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, mode, help, hasWhatsNew, seen.greeted]);

  if (!help || hidden) return null;
  if (editor && view === "closed") return null;

  const liveText = view === "tour" ? (found ? current?.text ?? "" : "") : view === "greet" ? help.greeting ?? help.purpose : answer || askNote || pill || (hint?.text ?? "");
  const size = mode === "noob" ? (isPhone ? 40 : 56) : mode === "novice" ? 40 : 28;
  const tips = mode === "expert" ? help.expert.tips : help.novice.tips;
  const otherTips = mode === "expert" ? help.novice.tips : help.expert.tips;
  const fitTips = (list: typeof tips) => list.filter((t) => !t.device || t.device === "any" || (t.device === "mobile") === isMobile);
  const whatsNew = (help.expert.whatsNew ?? []).filter((w) => w.version >= help.version);

  const nudgeShowing = view === "closed" && !say && Boolean(a.message) && mode !== "off";
  const shownFace = resolveKettleFace({
    view,
    scripted: face,
    waiting,
    nudgeMood: a.nudgeMood,
    nudgeShowing,
    asleep,
    hint: Boolean(hint),
    asking,
  });
  const glance =
    view === "tour" && rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : hint
        ? { x: hint.rect.left + hint.rect.width / 2, y: hint.rect.top + hint.rect.height / 2 }
        : null;

  const ask = async (event: { preventDefault: () => void } | null, confirmShop = false) => {
    event?.preventDefault();
    const text = (confirmShop ? askedRef.current : askDraft).trim();
    if (!text || asking) return;
    if (!confirmShop) {
      askedRef.current = text;
      setAsked(text);
    }
    setAsking(true);
    setConfirmBackup(false);
    setAnswer("");
    setAskNote("");
    try {
      const res = await fetch("/api/helper-ask", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: JSON.stringify({
          text,
          screenId: screen?.id ?? "",
          ...(confirmShop ? { confirm: "shop-backup" } : {}),
        }),
      });
      if (res.status === 401) {
        setAskNote("Sign in to ask.");
        return;
      }
      if (!res.ok || !res.body) {
        setAskNote(FALLBACK_NOTE);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let fellBack = false;
      let needsConfirm = false;
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        buf += decoder.decode(step.value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as { type?: string; text?: string; kind?: string };
          if (event.type === "delta" && event.text) setAnswer((cur) => cur + event.text);
          else if (event.type === "replace") setAnswer(event.text ?? "");
          else if (event.type === "confirm" && event.kind === "shop-backup") {
            needsConfirm = true;
            setAnswer(event.text ?? "");
          } else if (event.type === "refused" || event.type === "error") setAnswer(event.text ?? "");
          else if (event.type === "fallback") {
            fellBack = true;
            setAnswer("");
            setAskNote(FALLBACK_NOTE);
          }
        }
      }
      if (needsConfirm) setConfirmBackup(true);
      if (!fellBack && !needsConfirm) setAskDraft("");
    } catch {
      setAnswer("");
      setAskNote(FALLBACK_NOTE);
    } finally {
      setAsking(false);
    }
  };

  const greet = () => {
    if (!help) return;
    mark.mutate({ greeted: help.version });
  };
  const startTour = () => {
    greet();
    beginTour();
  };

  // Bubble placement for the walkthrough: beside the target on desktop, a
  // bottom sheet on phones.
  let bubbleStyle: CSSProperties = {};
  if (view === "tour" && !isPhone && rect) {
    const w = Math.min(340, window.innerWidth - 24);
    const below = rect.top + rect.height + 12;
    const roomBelow = window.innerHeight - below;
    const top = roomBelow > 190 ? below : Math.max(12, rect.top - 12 - 180);
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - w - 12);
    bubbleStyle = { position: "fixed", top, left, width: w };
  }

  return (
    <div className="no-print">
      <div className="sr-only" role="status" aria-live="polite">
        {liveText}
      </div>

      {view === "tour" && rect ? (
        <div
          aria-hidden
          className="crok-spotlight"
          style={{ top: rect.top - 6, left: rect.left - 6, width: rect.width + 12, height: rect.height + 12 }}
        />
      ) : null}

      {hint && view !== "tour" ? (
        <div
          className="crok-hint"
          style={{
            top: Math.min(hint.rect.top + hint.rect.height + 6, window.innerHeight - 60),
            left: Math.max(8, Math.min(hint.rect.left, window.innerWidth - 300)),
          }}
        >
          {hint.text}
        </div>
      ) : null}

      {/* The corner: kettle (or the small glyph) and its speech pill.
          On a phone, typing hides it visually but the box stays put. */}
      {!editor ? (
        <div
          ref={cornerRef}
          className={cn("crok-corner", isPhone && typing && view === "closed" && "is-reserved")}
          data-mode={mode}
          data-testid="crok-helper"
          aria-hidden={isPhone && typing && view === "closed" ? true : undefined}
        >
          <button
            ref={kettleRef}
            type="button"
            className={cn("crok-kettle-btn", mode === "off" && "is-off", mode === "expert" && "is-quiet")}
            aria-label={mode === "off" ? "Turn the crok helper back on" : "crok helper"}
            aria-haspopup="dialog"
            aria-expanded={view === "menu"}
            title={mode === "off" ? "Turn the helper back on" : "crok helper"}
            onClick={() => setView((v) => (v === "menu" ? "closed" : "menu"))}
            data-testid="crok-kettle"
          >
            <CrokKettle
              face={shownFace}
              size={size}
              motion={a.animate}
              glance={glance}
              className={cn(mode === "noob" && a.animate && !reduced && "crok-bob")}
            />
            {mode === "expert" && whatsNew.length && seen.greeted < help.version ? <span className="crok-dot" aria-hidden /> : null}
          </button>
          {pill && view === "closed" && mode !== "off" ? (
            <p className="crok-pill" data-testid="crok-pill">
              {pill}
              <button type="button" className="crok-x" aria-label="Dismiss" onClick={() => setSay("")}>
                ×
              </button>
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Greeting (Noob, first visit) */}
      {view === "greet" ? (
        <div
          ref={bubbleRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          className={cn("crok-bubble crok-bubble-corner", isPhone && "is-sheet")}
          data-testid="crok-greeting"
        >
          <button type="button" className="crok-x crok-x-top" aria-label="Close" onClick={() => { greet(); setView("closed"); }}>
            ×
          </button>
          <p id={titleId} className="crok-title">{screen?.label ?? "Welcome"}</p>
          <p className="crok-text">{help.greeting ?? help.purpose}</p>
          <p className="crok-purpose">{help.purpose}</p>
          <div className="crok-actions">
            {steps.length ? (
              <button type="button" className="crok-primary" onClick={startTour} autoFocus>
                Show me
              </button>
            ) : null}
            <button type="button" className="crok-secondary" onClick={() => { greet(); setView("closed"); }}>
              Not now
            </button>
            <button
              type="button"
              className="crok-link"
              onClick={() => {
                if (help) mark.mutate({ greeted: help.version, hidden: true });
                setView("closed");
              }}
            >
              Don't show again here
            </button>
          </div>
        </div>
      ) : null}

      {/* Walkthrough step */}
      {view === "tour" && current && found ? (
        <div
          ref={bubbleRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          aria-describedby={`${titleId}-text`}
          className={cn("crok-bubble", isPhone ? "is-sheet" : rect ? "is-anchored" : "crok-bubble-corner")}
          style={bubbleStyle}
          data-testid="crok-step"
        >
          <button type="button" className="crok-x crok-x-top" aria-label="Close the tour" onClick={() => endTour(false)}>
            ×
          </button>
          <p id={titleId} className="crok-title">
            {current.title ? `${stepLabel(step, plan?.length ?? 0)} · ${current.title}` : stepLabel(step, plan?.length ?? 0)}
          </p>
          <p id={`${titleId}-text`} className="crok-text">
            {waiting ? "One moment…" : current.text}
          </p>
          <div className="crok-actions">
            <button type="button" className="crok-secondary" disabled={step === 0} onClick={goBack}>
              Back
            </button>
            <button type="button" className="crok-primary" onClick={goNext}>
              {nextLabel(step, plan?.length ?? 0)}
            </button>
            <button type="button" className="crok-link" onClick={() => endTour(false)}>
              Skip tour
            </button>
          </div>
        </div>
      ) : null}

      {/* Menu: purpose, tour, tips, level */}
      {view === "menu" ? (
        <div
          ref={bubbleRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          className={cn("crok-bubble crok-bubble-corner crok-menu", isPhone && "is-sheet")}
          data-testid="crok-menu"
        >
          <button type="button" className="crok-x crok-x-top" aria-label="Close" onClick={() => setView("closed")}>
            ×
          </button>
          <p id={titleId} className="crok-title">
            {screen?.label ?? "This screen"}
          </p>
          {mode !== "off" ? (
            <form className="crok-ask" onSubmit={(event) => void ask(event)}>
              <LabGpuNotice />
              <div className="crok-ask-row">
                <label className="sr-only" htmlFor="crok-ask">Ask crok</label>
                <input
                  id="crok-ask"
                  value={askDraft}
                  maxLength={500}
                  placeholder="Ask about this screen"
                  onChange={(event) => setAskDraft(event.target.value)}
                  data-testid="crok-ask"
                />
                <button type="submit" className="crok-primary" disabled={asking || !askDraft.trim()}>
                  {asking ? "Thinking" : "Ask"}
                </button>
              </div>
              {!readyQ.data?.ready && !answer ? (
                <p className="crok-purpose">{readyQ.isPending ? "Checking the local model…" : FALLBACK_NOTE}</p>
              ) : null}
              {answer ? <p className="crok-text" data-testid="crok-answer">{answer}</p> : null}
              {answer && !confirmBackup ? (
                <KettleWiki screenId={screen?.id ?? ""} question={asked} answer={answer} onSaved={setAnswer} />
              ) : null}
              {confirmBackup ? (
                <div className="crok-actions">
                  <button type="button" className="crok-primary" data-testid="crok-backup-yes" disabled={asking} onClick={() => void ask(null, true)}>
                    Take a backup now
                  </button>
                  <button type="button" className="crok-secondary" disabled={asking} onClick={() => { setConfirmBackup(false); setAnswer(""); }}>
                    Not now
                  </button>
                </div>
              ) : null}
              {askNote ? <p className="crok-purpose">{askNote}</p> : null}
            </form>
          ) : null}
          {mode === "off" ? (
            <p className="crok-text">The helper is off here. Pick a level to bring it back.</p>
          ) : (
            <>
              <p className="crok-text">{help.purpose}</p>
              {help.pending ? null : (
                <>
                  {steps.length ? (
                    <button type="button" className="crok-primary mt-2" onClick={startTour}>
                      Show me how
                    </button>
                  ) : null}
                  {fitTips(tips).length ? (
                    <>
                      <p className="crok-sub">{mode === "expert" ? "Power tips" : "Good to know"}</p>
                      <ul className="crok-list">
                        {fitTips(tips).map((t) => (
                          <li key={t.text}>{t.text}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {mode === "expert" && help.expert.shortcuts?.length ? (
                    <>
                      <p className="crok-sub">Keyboard</p>
                      <ul className="crok-list">
                        {help.expert.shortcuts.map((k) => (
                          <li key={k.keys}>
                            <kbd className="crok-kbd">{k.keys}</kbd> {k.does}
                            {k.planned ? <span className="text-subtle"> (coming)</span> : null}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {mode === "expert" && whatsNew.length ? (
                    <>
                      <p className="crok-sub">What's new</p>
                      <ul className="crok-list">
                        {whatsNew.map((w) => (
                          <li key={w.text}>{w.text}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {fitTips(otherTips).length ? (
                    <button type="button" className="crok-link mt-1" aria-expanded={showOther} onClick={() => setShowOther((v) => !v)}>
                      {showOther ? "Fewer tips" : mode === "expert" ? "Basics" : "More tips"}
                    </button>
                  ) : null}
                  {showOther ? (
                    <ul className="crok-list">
                      {fitTips(otherTips).map((t) => (
                        <li key={t.text}>{t.text}</li>
                      ))}
                    </ul>
                  ) : null}
                </>
              )}
            </>
          )}
          <fieldset className="crok-levels">
            <legend className="crok-sub">Help level</legend>
            <div className="crok-seg" role="radiogroup" aria-label="Help level">
              {HELP_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  title={HELP_MODE_HINT[m]}
                  className={cn("crok-seg-btn", mode === m && "is-on")}
                  onClick={() => {
                    a.setMode(m);
                    setSay(m === "off" ? "" : `Got it: ${HELP_MODE_LABEL[m]}. ${HELP_MODE_HINT[m]}.`);
                    if (m === "off") setView("closed");
                  }}
                  data-testid={`crok-mode-${m}`}
                >
                  {HELP_MODE_LABEL[m]}
                </button>
              ))}
            </div>
            <button type="button" className="crok-link" onClick={() => a.setModeEverywhere(mode)}>
              Use {HELP_MODE_LABEL[mode]} on every screen
            </button>
            <label className="crok-check">
              <input
                type="checkbox"
                checked={a.animate}
                onChange={(e) => a.setAnimate(e.target.checked)}
                data-testid="crok-animate"
              />
              Animate helper
            </label>
          </fieldset>
          {mode === "noob" ? (
            <label className="crok-check">
              <input type="checkbox" checked={seen.hidden} onChange={(e) => mark.mutate({ hidden: e.target.checked })} />
              Don't greet me on this screen
            </label>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
