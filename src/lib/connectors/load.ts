/**
 * Every connector registers itself through a value this module reads.
 * package.json sets "sideEffects": false, so a side-effect-only import
 * (including import.meta.glob) is removed from the production bundle and
 * every connection then reports "That connection is not installed."
 */
import { registerConnector } from "./registry.ts";
import { jobnimbusConnector } from "./jobnimbus.ts";
import { procoreConnector } from "./procore.ts";
import { qbtimeConnector } from "./qbtime.ts";
import { qboConnector } from "./qbo.ts";
import { xeroConnector } from "./xero.ts";
import type { ConnectAdapter } from "./types.ts";

const ADAPTERS: ConnectAdapter[] = [qboConnector, xeroConnector, qbtimeConnector, procoreConnector, jobnimbusConnector];

/** Install every connector. The returned adapters are what the bundler has to keep. */
export function ensureConnectors(): ConnectAdapter[] {
  for (const adapter of ADAPTERS) {
    if (typeof adapter.pull !== "function" || adapter.allow.hosts.length === 0) {
      throw new Error(`${adapter.label} is not installed.`);
    }
    registerConnector(adapter);
  }
  return ADAPTERS;
}
