/**
 * Knapsack UI choice and sound, kept per browser until the prefs column is
 * wired through the server store. Default is the saucer; "cabinet" keeps the
 * old drawers for one release.
 */
import { parseSaucerPrefs, type SaucerPrefs } from "@/lib/link-cubby-saucer-core";

const KEY = "crok-knapsack-prefs";

export function readSaucerPrefs(): SaucerPrefs {
  try {
    return parseSaucerPrefs(JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "null"));
  } catch {
    return parseSaucerPrefs(null);
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** Cache locally right away; save to the server (link_cubbies.prefs) a moment later. */
export function writeSaucerPrefs(prefs: SaucerPrefs): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: keep in memory only */
  }
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void import("@/lib/link-cubby")
      .then((m) => m.saveKnapsackPrefs({ data: { prefs } }))
      .catch(() => {});
  }, 1500);
}

let synced = false;
/** Pull the server copy once per session; it wins over the local cache. */
export async function syncSaucerPrefs(): Promise<SaucerPrefs> {
  if (synced) return readSaucerPrefs();
  synced = true;
  try {
    const m = await import("@/lib/link-cubby");
    const server = await m.loadKnapsackPrefs();
    globalThis.localStorage?.setItem(KEY, JSON.stringify(server));
    return server;
  } catch {
    return readSaucerPrefs();
  }
}

let lastPoint: { x: number; y: number } | null = null;
if (typeof window !== "undefined") {
  const note = (e: MouseEvent) => {
    lastPoint = { x: e.clientX, y: e.clientY };
  };
  window.addEventListener("contextmenu", note, { capture: true, passive: true });
  window.addEventListener("pointerdown", note, { capture: true, passive: true });
}
export function lastPointer(): { x: number; y: number } | null {
  return lastPoint;
}

const cache = new Map<string, HTMLAudioElement>();
export function playKnapsack(name: "open" | "close" | "drop" | "pull", muted: boolean): void {
  if (muted || typeof Audio === "undefined") return;
  try {
    let a = cache.get(name);
    if (!a) {
      a = new Audio();
      const ogg = a.canPlayType("audio/ogg") !== "";
      a.src = `/knapsack/${name}.${ogg ? "ogg" : "mp3"}`;
      a.volume = 0.35;
      cache.set(name, a);
    }
    a.currentTime = 0;
    void a.play().catch(() => {});
  } catch {
    /* sound is optional */
  }
}
