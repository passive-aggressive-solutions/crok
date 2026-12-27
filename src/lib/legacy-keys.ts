/**
 * Browser storage keys moved from the old BOSS prefix to CROK.
 * Writes go to the new key. Reads try the new key, then the old one,
 * and copy an old value forward so nothing (theme, tabs, MFA) is lost.
 * The old key is left in place so a rollback still finds it.
 */

export const LAST_ESTIMATE_KEY = "crok.lastEstimate";
export const MFA_STORE_KEY = "crok_mfa";

/** crok.x / crok-x / crok_x / crok:x -> boss.x / boss-x / boss_x / boss:x */
export function legacyKeyFor(key: string): string | null {
  const m = /^crok([._:-])/.exec(key);
  return m ? `boss${key.slice(4)}` : null;
}

export function readStored(store: Storage, key: string): string | null {
  try {
    const cur = store.getItem(key);
    if (cur !== null) return cur;
    const legacy = legacyKeyFor(key);
    if (!legacy) return null;
    const old = store.getItem(legacy);
    if (old === null) return null;
    try {
      store.setItem(key, old);
    } catch {
      /* full or private mode: still return the old value */
    }
    return old;
  } catch {
    return null;
  }
}

export function removeStored(store: Storage, key: string): void {
  try {
    store.removeItem(key);
    const legacy = legacyKeyFor(key);
    if (legacy) store.removeItem(legacy);
  } catch {
    /* private mode */
  }
}
