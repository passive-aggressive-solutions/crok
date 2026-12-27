/**
 * Demo mode in the browser. The hosted demo build bakes it in (VITE_CROK_DEMO_MODE=1); an
 * installed server turns it on at runtime with CROK_DEMO_MODE=1 in /etc/crok/crok.env
 * (`crok setup demo`), so one package serves both. The root route loads the flag once.
 */
import { createServerFn } from "@tanstack/react-start";
import { useRouteContext } from "@tanstack/react-router";

export const demoBuild = import.meta.env.VITE_CROK_DEMO_MODE === "1";

const fetchDemoFlag = createServerFn({ method: "GET" }).handler(
  async () => (process.env.CROK_DEMO_MODE ?? "").trim() === "1",
);

let cached: boolean | undefined;

/** True when this server runs in demo mode. Cached in the browser after the first call. */
export async function loadDemoFlag(): Promise<boolean> {
  if (demoBuild) return true;
  const browser = typeof window !== "undefined";
  if (browser && cached !== undefined) return cached;
  let v = false;
  try {
    v = await fetchDemoFlag();
  } catch {
    v = false;
  }
  if (browser) cached = v;
  return v;
}

export function useDemoMode(): boolean {
  const ctx = useRouteContext({ strict: false }) as { demo?: boolean };
  return demoBuild || ctx?.demo === true;
}
