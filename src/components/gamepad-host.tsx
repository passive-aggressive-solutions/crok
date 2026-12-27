import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { deadzonedSticks } from "@/lib/gamepad/deadzone";
import { GAMEPAD_EVENT, type GamepadEventDetail } from "@/lib/gamepad/event";
import { bumpedQty } from "@/lib/gamepad/estimate";
import { nextFocus, nextTabIndex, type FocusBox } from "@/lib/gamepad/focus";
import { DEFAULT_GAMEPAD_MAP, type GamepadMap } from "@/lib/gamepad/map";
import { chooseBack, effectFor, isDestructiveControl, type ControlFact } from "@/lib/gamepad/safety";
import { freshStepState, settleStep, stepGamepad, type Emitted, type PadFrame } from "@/lib/gamepad/step";
import { getGamepadPrefs } from "@/lib/gamepad-prefs";

const RING = "crok-gamepad-focus";
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[role='tab']:not([disabled])",
].join(", ");

/**
 * Polls a standard gamepad while one is connected and this tab is focused.
 * Off until the person's Game controller setting is on. The first button
 * press arms it. Sticks alone do not.
 */
export function GamepadHost() {
  const prefs = useQuery({
    queryKey: ["gamepad-prefs"],
    queryFn: () => getGamepadPrefs(),
    staleTime: 60_000,
  });
  const enabled = prefs.data?.enabled === true;
  const map = prefs.data?.map ?? DEFAULT_GAMEPAD_MAP;
  const mapRef = useRef<GamepadMap>(map);
  mapRef.current = map;
  const mapKey = JSON.stringify(map);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let raf = 0;
    let settleNext = false;
    let state = freshStepState();
    let ringed: HTMLElement | null = null;

    function ring(el: HTMLElement | null) {
      if (ringed && ringed !== el) ringed.classList.remove(RING);
      ringed = el;
      if (!el) return;
      el.classList.add(RING);
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    function pads() {
      const list = navigator.getGamepads?.() ?? [];
      return [...list].filter((pad): pad is Gamepad => Boolean(pad && pad.connected && pad.mapping === "standard"));
    }

    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function pump() {
      raf = 0;
      if (!alive) return;
      const list = pads();
      if (!list.length) {
        state = freshStepState();
        ring(null);
        return;
      }
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        settleNext = true;
        return;
      }
      const pad = list[0]!;
      const frame: PadFrame = {
        mapping: pad.mapping,
        buttons: [...pad.buttons].map((button) => ({ pressed: button.pressed, value: button.value })),
        axes: [...pad.axes],
      };
      if (settleNext) {
        state = settleStep(state, frame, performance.now());
        settleNext = false;
        raf = requestAnimationFrame(pump);
        return;
      }
      const stepped = stepGamepad(state, frame, performance.now(), mapRef.current);
      state = stepped.state;
      for (const action of stepped.actions) applyAction(action, frame, ring);
      raf = requestAnimationFrame(pump);
    }

    function start() {
      if (!alive || raf) return;
      if (!pads().length) return;
      raf = requestAnimationFrame(pump);
    }

    function pause() {
      settleNext = true;
      stop();
    }

    function onDisconnect() {
      if (pads().length) return;
      state = freshStepState();
      ring(null);
      stop();
    }

    function onVisible() {
      if (document.visibilityState === "visible") start();
      else pause();
    }

    window.addEventListener("gamepadconnected", start);
    window.addEventListener("gamepaddisconnected", onDisconnect);
    window.addEventListener("focus", start);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", onVisible);
    start();
    return () => {
      alive = false;
      stop();
      ring(null);
      window.removeEventListener("gamepadconnected", start);
      window.removeEventListener("gamepaddisconnected", onDisconnect);
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, mapKey]);

  return null;
}

function visible(el: HTMLElement): boolean {
  if (el.closest("[aria-hidden='true']")) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function factFrom(el: HTMLElement): ControlFact {
  const guard = el.closest("[data-gamepad-guard]")?.getAttribute("data-gamepad-guard") ?? "";
  const name = el.getAttribute("aria-label") || el.innerText || el.getAttribute("title") || "";
  return {
    name: name.replace(/\s+/g, " ").trim(),
    testId: el.getAttribute("data-testid") ?? "",
    guard,
  };
}

function topLayer(): HTMLElement | null {
  const popovers = [...document.querySelectorAll("[popover]")].filter((el) => el.matches(":popover-open"));
  const pop = popovers[popovers.length - 1];
  if (pop instanceof HTMLElement) return pop;
  const dialogs = [...document.querySelectorAll("[role='dialog']")].filter((el): el is HTMLElement => el instanceof HTMLElement && visible(el));
  return dialogs[dialogs.length - 1] ?? null;
}

function roots(): HTMLElement[] {
  const layer = topLayer();
  if (layer) return [layer];
  const found: HTMLElement[] = [];
  for (const sel of ["main", "#estimate-tabs-host", "#estimate-save-desktop", "#estimate-identity-host", "#estimate-save-phone"]) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) found.push(el);
  }
  return found.length ? found : [];
}

function rowKey(el: HTMLElement): string {
  const node = el.closest("[data-gamepad-line], [data-gamepad-row], li, tr");
  if (!(node instanceof HTMLElement)) return `y:${Math.round(el.getBoundingClientRect().top)}`;
  const line = node.getAttribute("data-gamepad-line");
  if (line) return `line:${line}`;
  const marked = node.getAttribute("data-gamepad-row");
  if (marked) return `row:${marked}`;
  const parent = node.parentElement;
  const index = parent ? [...parent.children].indexOf(node) : 0;
  return `n:${index}:${Math.round(node.getBoundingClientRect().top / 4)}`;
}

function collect(): { id: string; el: HTMLElement; box: FocusBox }[] {
  const out: { id: string; el: HTMLElement; box: FocusBox }[] = [];
  const seen = new Set<HTMLElement>();
  for (const root of roots()) {
    for (const node of root.querySelectorAll(FOCUSABLE)) {
      if (!(node instanceof HTMLElement) || seen.has(node) || !visible(node)) continue;
      seen.add(node);
      const rect = node.getBoundingClientRect();
      const id = String(out.length);
      out.push({
        id,
        el: node,
        box: { id, x: rect.left, y: rect.top, w: rect.width, h: rect.height, row: rowKey(node) },
      });
    }
  }
  return out;
}

function writeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = Object.getPrototypeOf(el) as object;
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function performBack() {
  const layer = topLayer();
  if (!layer) {
    if (window.history.length > 1) window.history.back();
    return;
  }
  const buttons = [...layer.querySelectorAll("button")].filter((node): node is HTMLButtonElement => node instanceof HTMLButtonElement && !node.disabled);
  const choice = chooseBack(buttons.map((button, index) => ({ id: String(index), name: factFrom(button).name })));
  if (choice.kind === "click") {
    buttons[Number(choice.id)]?.click();
    return;
  }
  if (layer.matches(":popover-open")) {
    layer.hidePopover();
    return;
  }
  layer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

function moveTab(dir: -1 | 1, ring: (el: HTMLElement | null) => void) {
  const focus = document.activeElement;
  const fromFocus = focus instanceof Element ? focus.closest("[role='tablist']") : null;
  const estimate = document.querySelector("#estimate-tabs-host [role='tablist']");
  const list = fromFocus instanceof HTMLElement ? fromFocus : estimate instanceof HTMLElement ? estimate : document.querySelector("[role='tablist']");
  if (!(list instanceof HTMLElement)) return;
  const tabs = [...list.querySelectorAll("[role='tab']")].filter((node): node is HTMLElement => node instanceof HTMLElement && visible(node));
  const selected = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  const index = nextTabIndex(tabs.length, selected, dir);
  const tab = tabs[index];
  if (!tab) return;
  ring(tab);
  tab.click();
}

function focusedControl(): HTMLElement | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return null;
  if (el === document.body || el === document.documentElement) return null;
  return el;
}

function applyAction(emitted: Emitted, frame: PadFrame, ring: (el: HTMLElement | null) => void) {
  const focus = focusedControl();
  const line = focus?.closest("[data-gamepad-line]");
  const lineId = line?.getAttribute("data-gamepad-line") ?? null;
  const onDraftQty = focus?.getAttribute("data-gamepad-qty") === "draft";
  const destructive = focus ? isDestructiveControl(factFrom(focus)) : false;
  const effect = effectFor({
    action: emitted.action,
    long: emitted.long,
    destructive,
    onLine: Boolean(lineId),
    onDraftQty: onDraftQty === true,
  });
  const detail: GamepadEventDetail = {
    action: effect.type === "duplicate" ? "duplicate" : emitted.action,
    button: emitted.button,
    repeat: emitted.repeat,
    blocked: effect.type === "block",
    at: Date.now(),
    lineId,
    sticks: deadzonedSticks(frame.axes),
  };
  window.dispatchEvent(new CustomEvent(GAMEPAD_EVENT, { detail }));
  if (effect.type === "move") {
    const items = collect();
    const current = items.find((item) => item.el === document.activeElement);
    const id = nextFocus(items.map((item) => item.box), current?.id ?? null, effect.dir);
    const next = items.find((item) => item.id === id);
    if (next) ring(next.el);
    return;
  }
  if (effect.type === "click") {
    if (!focus) {
      const items = collect();
      const id = nextFocus(items.map((item) => item.box), null, "down");
      const next = items.find((item) => item.id === id);
      if (next) ring(next.el);
      return;
    }
    if (focus.hasAttribute("disabled") || focus.getAttribute("aria-disabled") === "true") return;
    if (isDestructiveControl(factFrom(focus))) return;
    focus.click();
    return;
  }
  if (effect.type === "back") {
    performBack();
    return;
  }
  if (effect.type === "tab") {
    moveTab(effect.dir, ring);
    return;
  }
  if (effect.type === "add-line") {
    const button = document.querySelector("[data-gamepad='add-line']");
    if (button instanceof HTMLButtonElement && !button.disabled) button.click();
    return;
  }
  if (effect.type === "part-search") {
    const field = document.querySelector("[data-gamepad='part-search'] textarea, [data-gamepad='part-search'] input");
    if (field instanceof HTMLElement) ring(field);
    return;
  }
  if (effect.type === "qty" && effect.target === "draft" && (focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement)) {
    writeValue(focus, String(bumpedQty(Number(focus.value), effect.delta)));
  }
}
