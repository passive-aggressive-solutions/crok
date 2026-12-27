/**
 * Coder autonomy settings. Server-only.
 * Reads run in install scope. A change is the software owner only (callers pass assertGateOwner first),
 * spends a coder.autonomy step-up grant, and that grant must have been made with a passkey.
 * jobAutonomyFor works out the level a new coder job runs at: the lower of the company level and the
 * queuing person's role ceiling. With no settings table or no rows it returns level 1, as before.
 */
import { commitMajorStep, stepUpRequired } from "./auth/mfa-methods-core.ts";
import { withInstallScope } from "./shop-scope.ts";
import {
  INSTALL_DEFAULT_KEY,
  autonomyScope,
  cleanCategories,
  cleanLevel,
  effectiveLevel,
  roleCeiling,
  settingFor,
  type AutonomyLevel,
  type AutonomySeat,
  type OwnerCategory,
} from "./coder-autonomy-core.ts";
import type { CoderAutonomyView, CoderAutonomyResult } from "./coder-autonomy.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const AUTONOMY_STEP_UP_OFF = "Coder autonomy changes need step-up, and step-up is off on this server. Nothing was changed.";
export const AUTONOMY_NEEDS_PASSKEY = "Changing coder autonomy needs a passkey. Confirm with your passkey and try again. Nothing was changed.";

type Row = { companyKey: string; level: AutonomyLevel; ownerCategories: OwnerCategory[]; updatedAt: string | null; method: string };

async function readRows(q: Q): Promise<Row[]> {
  const rows = await q<Record<string, unknown>>(
    `select company_key, level, owner_categories, updated_at, method from coder_autonomy_settings order by company_key`,
  );
  return rows.map((r) => {
    const d = r.updated_at instanceof Date ? r.updated_at : r.updated_at ? new Date(String(r.updated_at)) : null;
    return {
      companyKey: String(r.company_key),
      level: cleanLevel(r.level),
      ownerCategories: cleanCategories(r.owner_categories),
      updatedAt: d && Number.isFinite(d.getTime()) ? d.toISOString() : null,
      method: String(r.method ?? ""),
    };
  });
}

export async function loadCoderAutonomy(): Promise<CoderAutonomyView> {
  let rows: Row[] = [];
  let companies: { key: string; name: string }[] = [];
  let tableError: string | null = null;
  try {
    await withInstallScope(async (sql) => {
      const q: Q = (text, params) => sql.query(text, params ?? []);
      rows = await readRows(q);
      try {
        const list = await q<{ name: string; shop_id: string }>(
          `select coalesce(name, '') as name, btrim(shop_id) as shop_id from company where btrim(coalesce(shop_id, '')) <> '' order by id limit 200`,
        );
        companies = list.map((c) => ({ key: c.shop_id, name: c.name || c.shop_id }));
      } catch {
        companies = [];
      }
    });
  } catch {
    tableError = "The coder autonomy table is not on this server yet (migration 0281).";
  }
  return { allowed: true, stepUpOn: stepUpRequired(process.env), rows, companies, tableError };
}

export async function saveCoderAutonomy(
  userId: string,
  email: string,
  companyKey: string,
  levelRaw: number,
  categoriesRaw: readonly string[],
  grantId: string,
): Promise<CoderAutonomyResult> {
  if (!stepUpRequired(process.env)) throw new Error(AUTONOMY_STEP_UP_OFF);
  const level = cleanLevel(levelRaw);
  const categories = cleanCategories(categoriesRaw);
  const scope = autonomyScope(companyKey, level, categories);
  const { value: note, proof } = await withInstallScope(async (sql) => {
    const q: Q = (text, params) => sql.query(text, params ?? []);
    const grant = await q<{ method: string }>(
      `select method from shop_mfa_step where id = $1 and user_id = $2 and action = 'coder.autonomy' and used_at is null`,
      [grantId.trim(), userId],
    );
    if (grant[0] && grant[0].method !== "passkey") throw new Error(AUTONOMY_NEEDS_PASSKEY);
    return commitMajorStep(q, userId, "coder.autonomy", grantId, process.env, scope, async () => {
      await q(
        `insert into coder_autonomy_settings (company_key, level, owner_categories, updated_by, updated_email, method, updated_at)
         values ($1, $2, $3, $4, $5, 'passkey', now())
         on conflict (company_key) do update
           set level = excluded.level, owner_categories = excluded.owner_categories, updated_by = excluded.updated_by,
               updated_email = excluded.updated_email, method = excluded.method, updated_at = now()`,
        [companyKey, level, categories, userId, email],
      );
      const who = companyKey === INSTALL_DEFAULT_KEY ? "the install default" : `company ${companyKey}`;
      await q(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [
        userId,
        `Set coder autonomy for ${who} to level ${level}, owner approval for ${categories.join(", ") || "no categories"}.`,
      ]);
      return `Saved: level ${level} for ${who}.`;
    });
  });
  return { ok: true, proof, note };
}

/** The level and categories a new job is queued with. Never throws; falls back to level 1. */
export async function jobAutonomyFor(
  seat: AutonomySeat,
  shopId: string,
): Promise<{ level: AutonomyLevel; ownerCategories: OwnerCategory[]; shopId: string }> {
  let rows: Row[] = [];
  try {
    rows = await withInstallScope((sql) => readRows((text, params) => sql.query(text, params ?? [])));
  } catch {
    rows = [];
  }
  const setting = settingFor(rows, shopId);
  return { level: effectiveLevel(roleCeiling(seat), setting.level), ownerCategories: setting.ownerCategories, shopId };
}
