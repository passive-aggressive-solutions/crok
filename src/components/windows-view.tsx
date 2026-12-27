import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { PHONE_TAPS } from "@/lib/tap";
import { noteWindowsStep, openWindows } from "@/lib/windows";
import { markWindowsLive } from "@/lib/windows-slot";
import {
  GUAC_STATUS,
  recoveryOverlay,
  reduceRecovery,
  type RecoveryHow,
  type RecoveryState,
} from "@/lib/windows-recover-core";
import { WINDOWS_CLIENT_HEADER, WINDOWS_TAKEOVER_HEADER, windowsConnectQuery, windowsTunnelPath } from "@/lib/windows-tunnel-core";
import {
  WINDOWS_HIDE_MS,
  windowsConnectSize,
  windowsDisplayHeld,
  windowsLongTaskPause,
  type WindowsConnectSize,
} from "@/lib/windows-pane-core";

type GuacStatus = { code?: number; message?: string };
type GuacDisplay = {
  getElement: () => HTMLElement;
  scale: (scale: number) => void;
  getWidth: () => number;
  getHeight: () => number;
  onresize: (() => void) | null;
};
type GuacClient = {
  connect: (data: string) => void;
  disconnect: () => void;
  sendSize: (width: number, height: number) => void;
  sendKeyEvent: (pressed: number, keysym: number) => void;
  sendMouseState: (state: object) => void;
  getDisplay: () => GuacDisplay;
  createClipboardStream: (mimetype: string) => object;
  onerror: ((status: GuacStatus) => void) | null;
  onstatechange: ((state: number) => void) | null;
  onclipboard: ((stream: object, mimetype: string) => void) | null;
};
type Pointer = {
  onmousedown: ((state: object) => void) | null;
  onmouseup: ((state: object) => void) | null;
  onmousemove: ((state: object) => void) | null;
};
type GuacNs = {
  HTTPTunnel: new (url: string, crossDomain?: boolean, headers?: Record<string, string>) => {
    onerror: ((status: GuacStatus) => void) | null;
  };
  Client: new (tunnel: object) => GuacClient;
  Keyboard: new (el: Element) => {
    onkeydown: ((keysym: number) => boolean | void) | null;
    onkeyup: ((keysym: number) => void) | null;
    reset?: () => void;
  };
  Mouse: { new (el: Element): Pointer; Touchscreen?: new (el: Element) => Pointer };
  StringReader: new (stream: object) => { ontext: ((text: string) => void) | null; onend: (() => void) | null };
  StringWriter: new (stream: object) => { sendText: (text: string) => void; sendEnd: () => void };
};

const CTRL = 0xffe3;
const ALT = 0xffe9;
const DEL = 0xffff;
const GUAC_CONNECTED = 3;
const GUAC_DISCONNECTED = 5;

/** One tunnel at a time, including across a remount. The next open waits until the previous close finishes. */
let tunnelTurn: Promise<void> = Promise.resolve();

function afterTunnel(task: () => Promise<void>): Promise<void> {
  const run = tunnelTurn.then(task, task);
  tunnelTurn = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function clientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `win-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

function fit(guac: GuacClient, stage: HTMLElement) {
  const display = guac.getDisplay();
  const width = display.getWidth();
  const height = display.getHeight();
  if (width < 2 || height < 2) return;
  const scale = Math.min(stage.clientWidth / width, stage.clientHeight / height);
  if (scale > 0 && Number.isFinite(scale)) display.scale(scale);
}

function sendCtrlAltDel(guac: GuacClient) {
  guac.sendKeyEvent(1, CTRL);
  guac.sendKeyEvent(1, ALT);
  guac.sendKeyEvent(1, DEL);
  guac.sendKeyEvent(0, DEL);
  guac.sendKeyEvent(0, ALT);
  guac.sendKeyEvent(0, CTRL);
}

function splitPane(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.classList.contains("crok-page-split")) return true;
  try {
    const frame = window.frameElement;
    return frame instanceof HTMLElement && frame.dataset.pageSplit === "1";
  } catch {
    return false;
  }
}

function frameIsHidden(): boolean {
  try {
    const frame = window.frameElement;
    if (!(frame instanceof HTMLElement)) return false;
    return frame.style.visibility === "hidden" || frame.dataset.splitHidden === "1";
  } catch {
    return false;
  }
}

/**
 * The Windows desktop, drawn by CROK.
 * Guacamole's page, menus, and error bar are not loaded.
 */
export function WindowsView() {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const guacRef = useRef<GuacClient | null>(null);
  const retryRef = useRef<() => void>(() => {});
  const resumeRef = useRef<() => void>(() => {});
  const [full, setFull] = useState(false);
  const [snap, setSnap] = useState<RecoveryState>({ phase: "connecting", failures: 0 });
  const [hard, setHard] = useState<string | null>(null);

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const stage: HTMLDivElement = node;
    let stopped = false;
    let closing = false;
    let timer = 0;
    let resizeTimer = 0;
    let hideTimer = 0;
    let attempt = 0;
    let state: RecoveryState = { phase: "connecting", failures: 0 };
    const id = clientId();
    const ticketRef = { current: "" };
    const connectionRef = { current: "win-bench" };
    const liveRef = { current: false };
    const stalledRef = { current: false };
    const metrics = { width: 0, height: 0, dpi: 96 };
    let guac: GuacClient | null = null;
    let keyboard: { reset?: () => void } | null = null;
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("crok-windows");

    function publish(next: RecoveryState) {
      state = next;
      setSnap(next);
    }

    function readSize(): WindowsConnectSize | null {
      return windowsConnectSize({
        width: stage.clientWidth,
        height: stage.clientHeight,
        dpi: 96 * (window.devicePixelRatio || 1),
        split: splitPane(),
      });
    }

    function holdDisplay(client: GuacClient | null): boolean {
      const held = windowsDisplayHeld({
        width: stage.clientWidth,
        height: stage.clientHeight,
        frameHidden: frameIsHidden(),
      });
      const el = client?.getDisplay().getElement();
      if (el) el.style.visibility = held ? "hidden" : "";
      return held;
    }

    function waitForBox(): Promise<WindowsConnectSize | null> {
      const ready = readSize();
      if (ready) return Promise.resolve(ready);
      return new Promise((resolve) => {
        const observer = new ResizeObserver(() => {
          const size = readSize();
          if (!size) return;
          window.clearTimeout(timerId);
          observer.disconnect();
          resolve(size);
        });
        const timerId = window.setTimeout(() => {
          observer.disconnect();
          resolve(readSize());
        }, 2000);
        observer.observe(stage);
      });
    }

    function releaseTicket(): Promise<void> {
      const ticket = ticketRef.current;
      ticketRef.current = "";
      if (!ticket) return Promise.resolve();
      const path = windowsTunnelPath(ticket);
      if (!path) return Promise.resolve();
      return fetch(`${path}?release=1`, {
        method: "POST",
        keepalive: true,
        headers: { [WINDOWS_CLIENT_HEADER]: id },
      }).then(
        () => undefined,
        () => undefined,
      );
    }

    function shutdownClient(releaseSeatNow: boolean): Promise<void> {
      const client = guac;
      closing = true;
      liveRef.current = false;
      markWindowsLive(false);
      try {
        keyboard?.reset?.();
      } catch {
        /* already gone */
      }
      keyboard = null;
      const closed = new Promise<void>((resolve) => {
        if (!client) {
          resolve();
          return;
        }
        const cap = window.setTimeout(resolve, 500);
        client.onstatechange = (next) => {
          if (next !== GUAC_DISCONNECTED) return;
          window.clearTimeout(cap);
          resolve();
        };
        try {
          client.disconnect();
        } catch {
          window.clearTimeout(cap);
          resolve();
        }
      });
      return closed.then(() => {
        guac = null;
        guacRef.current = null;
        stage.replaceChildren();
        closing = false;
        return releaseSeatNow ? releaseTicket() : undefined;
      });
    }

    function note(step: "gave-up" | "handoff" | "paused") {
      const data =
        step === "paused"
          ? {
              step,
              panes: document.querySelectorAll("[data-split-slot]").length || 1,
              width: metrics.width,
              height: metrics.height,
              dpi: metrics.dpi,
            }
          : { step };
      void noteWindowsStep({ data }).catch(() => undefined);
    }

    function apply(event: Parameters<typeof reduceRecovery>[1]) {
      const prev = state.phase;
      const next = reduceRecovery(state, event);
      publish(next.state);
      if (next.state.phase === "gave-up" && prev !== "gave-up") note("gave-up");
      if (next.state.phase === "handed-off" && prev !== "handed-off") note("handoff");
      if (next.action.kind === "disconnect") {
        window.clearTimeout(timer);
        attempt += 1;
        void afterTunnel(() => shutdownClient(true));
        return;
      }
      if (next.action.kind === "connect") {
        window.clearTimeout(timer);
        void connect(next.action.how);
        return;
      }
      if (next.action.kind === "wait") {
        window.clearTimeout(timer);
        const how = next.action.how;
        timer = window.setTimeout(() => {
          publish({ phase: "connecting", failures: state.failures });
          void connect(how);
        }, next.action.delayMs);
      }
    }

    async function beginLive(how: RecoveryHow, mine: number) {
      if (how === "reset") channel?.postMessage({ clientId: id });
      let opened: { ticket: string; connectionId: string };
      try {
        if (how === "reset" || !ticketRef.current) {
          const res = await openWindows();
          opened = { ticket: res.ticket, connectionId: res.connectionId };
        } else {
          opened = { ticket: ticketRef.current, connectionId: connectionRef.current };
        }
      } catch (err) {
        if (stopped || mine !== attempt) return;
        const message = err instanceof Error ? err.message : "Could not open Windows.";
        if (/access|not turned on|isn't configured|not configured|screen is off|disabled in the demo/i.test(message)) {
          setHard(message);
          publish({ phase: "idle", failures: state.failures });
          return;
        }
        apply({ type: "failed", code: GUAC_STATUS.UPSTREAM_UNAVAILABLE, message });
        return;
      }
      if (stopped || mine !== attempt) return;
      if (!windowsTunnelPath(opened.ticket)) {
        apply({ type: "failed", code: GUAC_STATUS.UPSTREAM_UNAVAILABLE, message: "open" });
        return;
      }
      ticketRef.current = opened.ticket;
      connectionRef.current = opened.connectionId;
      const size = await waitForBox();
      if (stopped || mine !== attempt) return;
      if (!size) return;
      metrics.width = size.width;
      metrics.height = size.height;
      metrics.dpi = size.dpi;
      const mod = (await import("guacamole-common-js")) as { default: GuacNs };
      if (stopped || mine !== attempt) return;
      const Guacamole = mod.default;
      const headers: Record<string, string> = { [WINDOWS_CLIENT_HEADER]: id };
      if (how === "reset") headers[WINDOWS_TAKEOVER_HEADER] = "1";
      const tunnel = new Guacamole.HTTPTunnel(windowsTunnelPath(opened.ticket) as string, false, headers);
      const client = new Guacamole.Client(tunnel);
      guac = client;
      guacRef.current = client;
      const display = client.getDisplay().getElement();
      display.tabIndex = 0;
      display.style.outline = "none";
      stage.replaceChildren(display);
      const pointer = (stateObj: object) => client.sendMouseState(stateObj);
      const mouse = new Guacamole.Mouse(display);
      mouse.onmousedown = mouse.onmouseup = mouse.onmousemove = pointer;
      if (Guacamole.Mouse.Touchscreen) {
        const touch = new Guacamole.Mouse.Touchscreen(display);
        touch.onmousedown = touch.onmouseup = touch.onmousemove = pointer;
      }
      if (!keyboard) {
        const keys = new Guacamole.Keyboard(stage);
        keyboard = keys;
        keys.onkeydown = (keysym) => {
          const current = guacRef.current;
          if (!current) return false;
          current.sendKeyEvent(1, keysym);
          return true;
        };
        keys.onkeyup = (keysym) => guacRef.current?.sendKeyEvent(0, keysym);
      }
      display.addEventListener("paste", (event) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!text) return;
        event.preventDefault();
        const stream = client.createClipboardStream("text/plain");
        const writer = new Guacamole.StringWriter(stream);
        writer.sendText(text);
        writer.sendEnd();
      });
      client.onclipboard = (stream, mimetype) => {
        if (!mimetype.startsWith("text/plain")) return;
        const reader = new Guacamole.StringReader(stream);
        let text = "";
        reader.ontext = (chunk) => {
          text += chunk;
        };
        reader.onend = () => {
          void navigator.clipboard?.writeText(text).catch(() => undefined);
        };
      };
      client.getDisplay().onresize = () => fit(client, stage);
      let sawError = false;
      const onStatus = (status: GuacStatus) => {
        if (closing || stopped || mine !== attempt || sawError) return;
        const code = Number(status?.code ?? GUAC_STATUS.UPSTREAM_UNAVAILABLE);
        if (code === GUAC_STATUS.SUCCESS) return;
        sawError = true;
        apply({ type: "failed", code, message: status?.message || "" });
      };
      client.onerror = onStatus;
      tunnel.onerror = onStatus;
      client.onstatechange = (next) => {
        if (stopped || mine !== attempt || next !== GUAC_CONNECTED) return;
        liveRef.current = true;
        stalledRef.current = false;
        markWindowsLive(true);
        channel?.postMessage({ clientId: id, live: true });
        apply({ type: "connected" });
        holdDisplay(client);
        fit(client, stage);
        display.focus();
      };
      let timezone: string | undefined;
      try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      } catch {
        timezone = undefined;
      }
      client.connect(windowsConnectQuery({ width: size.width, height: size.height, dpi: size.dpi, timezone }));
      try {
        client.sendSize(size.width, size.height);
      } catch {
        /* the tunnel accepts size after it is open */
      }
      holdDisplay(client);
    }

    function connect(how: RecoveryHow) {
      const mine = ++attempt;
      void afterTunnel(async () => {
        if (stopped || mine !== attempt) return;
        await shutdownClient(how === "reset");
        if (stopped || mine !== attempt) return;
        await beginLive(how, mine);
      });
    }

    function stall() {
      if (!liveRef.current || stalledRef.current) return;
      stalledRef.current = true;
      liveRef.current = false;
      note("paused");
      apply({ type: "stall" });
    }

    retryRef.current = () => {
      setHard(null);
      stalledRef.current = false;
      apply({ type: "retry" });
    };
    resumeRef.current = () => {
      stalledRef.current = false;
      apply({ type: "resume" });
    };

    const onVis = () => {
      if (document.visibilityState === "hidden") {
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
          if (document.visibilityState !== "hidden" || stopped) return;
          apply({ type: "hide" });
        }, WINDOWS_HIDE_MS);
        return;
      }
      window.clearTimeout(hideTimer);
      apply({ type: "show" });
    };
    const onHide = () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(timer);
      attempt += 1;
      apply({ type: "unload" });
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onHide);
    if (channel) {
      channel.onmessage = (event) => {
        const other = event.data && typeof event.data === "object" && "clientId" in event.data ? String(event.data.clientId) : "";
        if (other && other !== id && !(event.data as { live?: boolean }).live) {
          apply({ type: "failed", code: GUAC_STATUS.SESSION_CONFLICT, message: "crok-handoff" });
        }
      };
    }
    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const current = guacRef.current;
        if (holdDisplay(current)) return;
        const size = readSize();
        if (!current || !size) return;
        metrics.width = size.width;
        metrics.height = size.height;
        metrics.dpi = size.dpi;
        try {
          current.sendSize(size.width, size.height);
        } catch {
          /* not open yet */
        }
        fit(current, stage);
      }, 200);
    });
    observer.observe(stage);
    let longTasks: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== "undefined") {
      try {
        longTasks = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (windowsLongTaskPause(entry.duration, liveRef.current)) stall();
          }
        });
        longTasks.observe({ type: "longtask", buffered: false });
      } catch {
        longTasks = null;
      }
    }
    void connect("reset");

    return () => {
      stopped = true;
      liveRef.current = false;
      markWindowsLive(false);
      window.clearTimeout(timer);
      window.clearTimeout(resizeTimer);
      window.clearTimeout(hideTimer);
      observer.disconnect();
      longTasks?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onHide);
      attempt += 1;
      void afterTunnel(() => shutdownClient(true));
      channel?.close();
    };
  }, []);

  function toggleFullScreen() {
    const node = rootRef.current;
    if (!node) return;
    if (document.fullscreenElement === node) {
      void document.exitFullscreen();
      return;
    }
    void node.requestFullscreen();
  }

  const overlay = hard ? null : recoveryOverlay(snap);
  const label = full ? "Exit full screen" : "Full screen";
  const showRetry = snap.phase === "gave-up" || snap.phase === "handed-off";
  const stalled = snap.phase === "stalled";

  return (
    <div
      ref={rootRef}
      data-testid="windows-pane"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-bg ${PHONE_TAPS}`}
      style={{ contain: "paint" }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-1 sm:px-4">
        <span className="text-xs font-medium">Windows</span>
        <button
          type="button"
          data-help="win-open"
          className="ml-auto inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-surface px-3 text-xs"
          onClick={() => retryRef.current()}
        >
          Reconnect
        </button>
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-surface px-3 text-xs"
          disabled={snap.phase !== "live"}
          onClick={() => {
            const current = guacRef.current;
            if (current) sendCtrlAltDel(current);
          }}
        >
          Ctrl+Alt+Del
        </button>
        <button
          type="button"
          data-testid="windows-fullscreen"
          className="inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-surface px-3 text-xs"
          aria-pressed={full}
          onClick={toggleFullScreen}
        >
          {full ? <Minimize2 className="size-3.5" aria-hidden /> : <Maximize2 className="size-3.5" aria-hidden />}
          {label}
        </button>
      </div>
      {hard ? (
        <p className="px-3 py-2 text-sm text-danger sm:px-4" role="alert" data-testid="windows-signin-error">
          {hard}
        </p>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <div ref={stageRef} data-testid="windows-stage" className="absolute inset-0 h-full w-full overflow-hidden bg-bg" />
        {overlay ? (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-3" role="status" aria-live="polite">
            <div
              data-testid="windows-recovery"
              className="pointer-events-auto max-w-sm rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg shadow"
            >
              {stalled ? (
                <button
                  type="button"
                  data-testid="windows-paused"
                  className="h-8 rounded-sm border border-border bg-bg px-3 text-xs"
                  onClick={() => resumeRef.current()}
                >
                  {overlay}
                </button>
              ) : (
                <p>{overlay}</p>
              )}
              {showRetry ? (
                <button
                  type="button"
                  data-testid="windows-try-again"
                  className="mt-2 h-8 rounded-sm border border-border bg-bg px-3 text-xs"
                  onClick={() => retryRef.current()}
                >
                  Try again
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
