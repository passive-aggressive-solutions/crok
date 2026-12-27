/**
 * Company Grok settings and the monthly token count.
 * Counts stay on ai_audit. The cap stays on ai_caps.
 */
import { AiChatError, type AiViewer, type Query } from "./ai-chat-core.ts";
import { shopIsDemo } from "./demo-ai-caps.ts";
import { canUseGrok } from "./grok-access.ts";
import { grokCapLevel, normGrokModel, GROK_OWNER_ONLY, type GrokLevel } from "./grok-core.ts";
export const GROK_ACK = "Acknowledge xAI's terms before turning Grok on.";
export const GROK_DEMO = "A demo company cannot turn on Grok.";
export const GROK_PICK = "Pick at least one Grok model.";
export const GROK_MODEL = "That Grok model is not allowed on this server.";
export const GROK_CAP = "The monthly token cap must be a whole number, or blank for no cap.";

export type GrokUsage = {
  enabled: boolean;
  monthTokens: number;
  monthlyCap: number | null;
  level: GrokLevel;
};

export type GrokAdmin = GrokUsage & {
  acknowledged: boolean;
  modelIds: string[];
  shopId: string;
};

export type GrokSave = {
  enabled: boolean;
  acknowledged: boolean;
  modelIds: string[];
  monthlyCap: number | null;
};

const MONTH = `(date_trunc('month', now() at time zone 'America/New_York') at time zone 'America/New_York')`;

export async function loadGrokUsage(q: Query, shopId: string): Promise<GrokUsage> {
  const [flag, cap, used] = await Promise.all([
    q<{ enabled: boolean }>(`select enabled from ai_grok where shop_id = $1`, [shopId]),
    q<{ grok_monthly_tokens: number | null }>(`select grok_monthly_tokens from ai_caps where shop_id = $1`, [shopId]),
    q<{ tokens: number }>(
      `select coalesce(sum(coalesce(total_tokens, coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0))), 0)::int as tokens
         from ai_audit
        where shop_id = $1 and backend = 'grok' and outcome = 'ok' and created_at >= ${MONTH}`,
      [shopId],
    ),
  ]);
  const monthlyCap = cap[0]?.grok_monthly_tokens == null ? null : Number(cap[0].grok_monthly_tokens);
  const monthTokens = Number(used[0]?.tokens ?? 0);
  return {
    enabled: flag[0]?.enabled === true,
    monthTokens: Number.isFinite(monthTokens) ? monthTokens : 0,
    monthlyCap: monthlyCap != null && Number.isFinite(monthlyCap) ? monthlyCap : null,
    level: grokCapLevel(monthTokens, monthlyCap),
  };
}

export async function readGrokAdmin(q: Query, v: AiViewer): Promise<GrokAdmin> {
  const [usage, ack, models] = await Promise.all([
    loadGrokUsage(q, v.shopId),
    q<{ acknowledged: boolean }>(
      `select acknowledged_at is not null as acknowledged from ai_grok where shop_id = $1`,
      [v.shopId],
    ),
    q<{ model_id: string }>(
      `select model_id from ai_models where shop_id = $1 and backend = 'grok' and enabled order by model_id`,
      [v.shopId],
    ),
  ]);
  return {
    ...usage,
    acknowledged: ack[0]?.acknowledged === true,
    modelIds: models.map((row) => row.model_id),
    shopId: v.shopId,
  };
}

export function parseMonthlyCap(raw: number | null): number | null {
  if (raw == null) return null;
  if (!Number.isInteger(raw) || raw < 1 || raw > 1_000_000_000) throw new AiChatError(GROK_CAP);
  return raw;
}

export function grokModelIds(raw: readonly string[], catalog: readonly string[]): string[] {
  const ids: string[] = [];
  for (const item of raw) {
    const id = normGrokModel(item);
    if (!id || !catalog.includes(id)) throw new AiChatError(GROK_MODEL);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export async function saveGrokShop(q: Query, v: AiViewer, input: GrokSave, catalog: readonly string[]): Promise<void> {
  if (!(await canUseGrok(q, v.userId))) throw new AiChatError(GROK_OWNER_ONLY, 403);
  if (input.enabled && (await shopIsDemo(q, v.shopId))) throw new AiChatError(GROK_DEMO, 403);
  if (input.enabled && !input.acknowledged) throw new AiChatError(GROK_ACK);
  const ids = grokModelIds(input.modelIds, catalog);
  if (input.enabled && ids.length === 0) throw new AiChatError(GROK_PICK);
  const cap = parseMonthlyCap(input.monthlyCap);
  await q(
    `insert into ai_grok (shop_id, enabled, acknowledged_at, acknowledged_by, updated_by, updated_at)
     values ($1, $2, case when $3 then now() else null end, case when $3 then $4 else '' end, $4, now())
     on conflict (shop_id) do update set
       enabled = excluded.enabled,
       acknowledged_at = case
         when ai_grok.acknowledged_at is not null then ai_grok.acknowledged_at
         else excluded.acknowledged_at end,
       acknowledged_by = case
         when ai_grok.acknowledged_by <> '' then ai_grok.acknowledged_by
         else excluded.acknowledged_by end,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, input.enabled, input.acknowledged, v.userId],
  );
  await q(`delete from ai_models where shop_id = $1 and backend = 'grok'`, [v.shopId]);
  for (const id of ids) {
    await q(
      `insert into ai_models (shop_id, display_name, model_id, enabled, backend, updated_by, updated_at)
       values ($1, $2, $3, true, 'grok', $4, now())`,
      [v.shopId, id.slice(0, 60), id, v.userId],
    );
  }
  await q(
    `insert into ai_caps (shop_id, grok_monthly_tokens, updated_by, updated_at)
     values ($1, $2, $3, now())
     on conflict (shop_id) do update set
       grok_monthly_tokens = excluded.grok_monthly_tokens,
       updated_by = excluded.updated_by,
       updated_at = now()`,
    [v.shopId, cap, v.userId],
  );
}
