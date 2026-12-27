/**
 * Read whether `crok status` should say setup is complete.
 * No CLI and no process.exit, so a test can call this against PGlite.
 */
import { isRealOwner, ownerLabel, setupIsComplete } from "./crok-setup-interview-core.mjs";

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 */
export async function readSetupStatus(q) {
  const setup = (await q(`select company_name, completed_at, mail_skipped from crok_setup where id = 1`))[0];
  let owners = [];
  try {
    owners = await q(`select email, source from shop_owner`);
  } catch {
    owners = [];
  }
  return {
    complete: setupIsComplete({ completedAt: setup?.completed_at, owners }),
    wizardDone: Boolean(setup?.completed_at),
    ownerEmail: ownerLabel(owners),
    companyName: String(setup?.company_name || ""),
    mailSkipped: Boolean(setup?.mail_skipped),
    owners,
    realOwner: owners.some(isRealOwner),
  };
}
