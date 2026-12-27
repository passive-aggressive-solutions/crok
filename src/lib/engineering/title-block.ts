/**
 * Shop title-block settings, and the dwg2dxf read used during import planning.
 * dwg2dxf is GPLv3. CROK starts it as a separate process and does not link it.
 * A missing program leaves the import in place.
 */
import type { Sql } from "../db.ts";
import { requireMajorStepUp } from "../auth/mfa-methods-core.ts";
import { CONVERT_MAX_INPUT, CONVERT_MAX_OUTPUT, CONVERT_TIMEOUT_MS, convertDwgToDxf } from "./dwg-convert.ts";
import { assertEngineeringOpen, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { canEditVaultSettings } from "./roles.ts";
import type { VaultActor } from "./store.ts";
import {
  DEFAULT_TITLE_TAGS,
  cleanTitleTags,
  parseStoredTags,
  type TitleTag,
} from "./title-block-core.ts";

export type { FieldSource, FieldSources, FilledTitle, TitleBlockState, TitleExtract, TitleField, TitleTag } from "./title-block-core.ts";
export {
  DEFAULT_TITLE_TAGS,
  SOURCE_LABEL,
  TITLE_BLOCK_UNAVAILABLE,
  TITLE_FIELD_LABEL,
  TITLE_FIELDS,
  cleanTitleTags,
  emptySources,
  fillFromTitleBlock,
  materialFromProperties,
  normalizeTag,
  parseStoredTags,
  parseTitleBlock,
  publicProperties,
  readImportMeta,
} from "./title-block-core.ts";

export type TitleDxfRead = { ok: true; dxf: string } | { ok: false; missing: boolean; detail: string };

type Env = Record<string, string | undefined>;

const DENIED = "You cannot do that to a drawing.";

/**
 * Convert DWG bytes with dwg2dxf. The bytes are written in a private temp directory.
 * The vault path is never an argument.
 */
export async function readTitleDxf(bytes: Buffer, opts?: { binary?: string }): Promise<TitleDxfRead> {
  const converted = await convertDwgToDxf(bytes, {
    binary: opts?.binary,
    timeoutMs: CONVERT_TIMEOUT_MS,
    maxInput: CONVERT_MAX_INPUT,
    maxOutput: CONVERT_MAX_OUTPUT,
  });
  if (!converted.ok) return { ok: false, missing: converted.missing, detail: converted.detail };
  return { ok: true, dxf: converted.dxf.toString("utf8") };
}

function enabledFlag(value: boolean | string | null | undefined): boolean {
  return value === true || value === "t" || value === "true";
}

export async function loadTitleSettings(sql: Sql, shopId: string): Promise<{ enabled: boolean; tags: TitleTag[] | null }> {
  const rows = await sql.query<{ enabled: boolean | string | null; mapping: string | null }>(
    `select enabled, mapping from drawing_title_maps where shop_id = $1`,
    [shopId],
  );
  const row = rows[0];
  if (!row) return { enabled: true, tags: null };
  return { enabled: enabledFlag(row.enabled), tags: parseStoredTags(row.mapping ?? "") };
}

export type TitleMapView = {
  enabled: boolean;
  tags: TitleTag[];
  usingDefaults: boolean;
};

function qOf(sql: Sql) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

export async function readTitleMap(sql: Sql, actor: VaultActor): Promise<EngineeringNotFound | TitleMapView> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  if (!canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
  const loaded = await loadTitleSettings(sql, actor.shopId);
  const usingDefaults = loaded.tags == null;
  return {
    enabled: loaded.enabled,
    tags: loaded.tags ?? [...DEFAULT_TITLE_TAGS],
    usingDefaults,
  };
}

export async function saveTitleMap(
  sql: Sql,
  actor: VaultActor,
  input: { enabled: boolean; tags: readonly { tag?: unknown; field?: unknown }[] },
  grantId: string,
  env: Env,
): Promise<EngineeringNotFound | { ok: true }> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  if (!canEditVaultSettings(actor)) throw new Error(DENIED);
  const tags = cleanTitleTags(input.tags);
  const mapping = JSON.stringify(tags);
  if (mapping.length > 8000) throw new Error("The tag map is too long.");
  await requireMajorStepUp(qOf(sql), actor.userId, "drawing.settings", grantId, env, "title-block");
  await sql.query(
    `insert into drawing_title_maps (shop_id, enabled, mapping, updated_at)
     values ($1, $2, $3, now())
     on conflict (shop_id) do update set
       enabled = excluded.enabled,
       mapping = excluded.mapping,
       updated_at = now()`,
    [actor.shopId, input.enabled, mapping],
  );
  await sql.query(
    `insert into drawing_events (shop_id, drawing_id, revision_id, action, actor, detail)
     values ($1, null, null, 'title-map.save', $2, $3)`,
    [actor.shopId, actor.userId, input.enabled ? "on" : "off"],
  );
  return { ok: true };
}
