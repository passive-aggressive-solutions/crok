/**
 * Shop owner from setup (installer phase 0).
 *
 * The owner is stored in shop_owner (migration 0062). Until a row exists, shop.ts falls back
 * to CROK_OWNER_EMAILS or the legacy owner, so an install that never ran setup (including
 * today's crok.us.com production) behaves exactly as before.
 */
import { normalizeEmail, setOwnerEmails } from "@/lib/shop";
import { pickOwners } from "@/lib/owner-core";

const TTL_MS = 60_000;
let loadedAt = 0;
let inflight: Promise<void> | null = null;

async function load(): Promise<void> {
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql.query<{ email: string }>(`select email from shop_owner`);
    setOwnerEmails(pickOwners(rows.map((r) => r.email)));
  } catch {
    // Table missing (migration not applied yet) or DB hiccup: keep the fallback owner.
    setOwnerEmails([]);
  }
  loadedAt = Date.now();
}

/** Refresh the cached owner list at most once a minute. Never throws. */
export async function refreshOwners(force = false): Promise<void> {
  if (!force && loadedAt && Date.now() - loadedAt < TTL_MS) return;
  inflight ??= load().finally(() => {
    inflight = null;
  });
  await inflight;
}

/**
 * Record the owner during the setup interview. Only succeeds while no owner is stored, so a
 * signed-in user cannot claim ownership later. The /setup wizard inserts into shop_owner in its
 * own transaction; this helper remains for other callers that need the same rule.
 */
export async function claimOwnerAtSetup(email: string, source = "setup"): Promise<boolean> {
  const value = normalizeEmail(email);
  if (!value.includes("@")) throw new Error("A valid owner email is required.");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const rows = await sql.query<{ email: string }>(
    `insert into shop_owner (email, source)
     select $1, $2 where not exists (select 1 from shop_owner)
     returning email`,
    [value, source],
  );
  await refreshOwners(true);
  return rows.length > 0;
}
