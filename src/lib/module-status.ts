type Sql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };
import { CHAT_MODULE_ID, isOpenStatus, MODULE_STATUSES, normalizeModuleId, type ModuleStatus, type ModuleStatusOverrides } from "./modules.ts";

/** No company_module row means Windows is on. A status insert must not take the false default. */
export const WINDOWS_MODULE_ID = "windows";

/**
 * Status save for one module. Conflict updates status only, so an existing
 * installed/ready pair (including a deliberate Windows off) is left alone.
 * A brand-new Windows row is inserted already on, because absence means on.
 * Every other new row keeps the column default (off), which matches "no row".
 */
export function moduleStatusWrite(id: string, status: string | null): { text: string; params: unknown[] } {
  if (status === null) {
    return { text: `update company_module set status = null where module_id = $1`, params: [id] };
  }
  if (id === WINDOWS_MODULE_ID) {
    return {
      text: `insert into company_module (module_id, status, installed, ready)
             values ($1, $2, true, true)
             on conflict (module_id) do update set status = excluded.status`,
      params: [id, status],
    };
  }
  return {
    text: `insert into company_module (module_id, status)
           values ($1, $2)
           on conflict (module_id) do update set status = excluded.status`,
    params: [id, status],
  };
}

/**
 * installed=false and ready=false is what a status-only insert writes via column
 * defaults. The Windows checkbox writes the same pair, and logs "turned Windows off".
 * Restore only when that sentence was never recorded. A recorded off stays off.
 */
export function shouldRestoreWindowsInstall(
  row: { installed: boolean; ready: boolean } | undefined,
  recordedOff: boolean,
): boolean {
  if (!row || row.installed || row.ready) return false;
  return !recordedOff;
}

function pgBool(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

/**
 * Company status overrides from company_module.status (migration 0047). Previews share the
 * production database and skip migrations, so a missing table or column reads as "no overrides".
 */
export async function statusColumnReady(sql: Pick<Sql, "query">): Promise<boolean> {
  try {
    const r = await sql.query<{ ok: boolean }>(
      `select exists (select 1 from information_schema.columns
        where table_schema = current_schema() and table_name = 'company_module' and column_name = 'status') as ok`,
    );
    return Boolean(r[0]?.ok);
  } catch {
    return false;
  }
}

/**
 * A closed Chat row (Hidden, Planned, In progress) greys the Chat tab. Clear it
 * so the next load matches the built-in Live status. No manual database edit.
 * Live and Beta rows stay.
 */
export async function clearClosedChatOverride(sql: Pick<Sql, "query">): Promise<void> {
  await sql.query(
    `update company_module set status = null
     where module_id = $1 and status is not null and status not in ('live', 'beta')`,
    [CHAT_MODULE_ID],
  );
}

/** Put Windows back on when a status insert created the row. No-op after a recorded off switch. */
export async function restoreWindowsInstall(sql: Pick<Sql, "query">): Promise<boolean> {
  let row: { installed: boolean; ready: boolean } | undefined;
  try {
    const rows = await sql.query<{ installed: unknown; ready: unknown }>(
      `select installed, ready from company_module where module_id = $1`,
      [WINDOWS_MODULE_ID],
    );
    if (rows[0]) row = { installed: pgBool(rows[0].installed), ready: pgBool(rows[0].ready) };
  } catch {
    return false;
  }
  if (!row || row.installed || row.ready) return false;
  let recordedOff = false;
  try {
    const reg = await sql.query<{ ok: boolean }>(`select to_regclass('shop_changes') is not null as ok`);
    if (reg[0]?.ok) {
      const hit = await sql.query(
        `select 1 as ok from shop_changes where sentence ilike '%turned Windows off%' limit 1`,
      );
      recordedOff = hit.length > 0;
    }
  } catch {
    return false;
  }
  if (!shouldRestoreWindowsInstall(row, recordedOff)) return false;
  await sql.query(
    `update company_module set installed = true, ready = true
     where module_id = $1 and installed = false and ready = false`,
    [WINDOWS_MODULE_ID],
  );
  return true;
}

export async function readModuleOverrides(sql: Pick<Sql, "query">): Promise<ModuleStatusOverrides> {
  if (!(await statusColumnReady(sql))) return {};
  try {
    const rows = await sql.query<{ module_id: string; status: string | null }>(
      `select module_id, status from company_module where status is not null`,
    );
    const out: ModuleStatusOverrides = {};
    let closedChat = false;
    for (const r of rows) {
      if (!r.status || !MODULE_STATUSES.includes(r.status as ModuleStatus)) continue;
      const id = normalizeModuleId(r.module_id);
      const status = r.status as ModuleStatus;
      if (id === CHAT_MODULE_ID && !isOpenStatus(status)) {
        closedChat = true;
        continue;
      }
      out[id] = status;
    }
    if (closedChat) {
      try {
        await clearClosedChatOverride(sql);
      } catch {
        // The closed row is already left out of the result. The next read retries the clear.
      }
    }
    return out;
  } catch {
    return {};
  }
}
