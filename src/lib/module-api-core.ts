/**
 * Module API core for the read-only Estimating cut.
 * The company comes from the key. A session cookie is not a credential.
 * Turning a module off, and creating a key, need an Owner or Admin and MFA step-up.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { commitMajorStep, type Q } from "./auth/mfa-methods-core.ts";
import { MODULE_REGISTRY, STATUS_LOCKED } from "./modules.ts";

/** Event names fixed for Estimating. Delivery is a later cut. Do not add names here. */
export const ESTIMATE_WEBHOOK_EVENTS = [
  "estimate.created",
  "estimate.updated",
  "estimate.cloned",
  "estimate.revision.published",
  "estimate.signoff.pending",
  "estimate.signoff.decided",
  "estimate.section.removed",
] as const;

export type EstimateWebhookEvent = (typeof ESTIMATE_WEBHOOK_EVENTS)[number];

const ESTIMATE_MODULE = "estimate";

export type ApiActor = {
  userId: string;
  shopId: string;
  role: string;
  isOwner: boolean;
};

/** Owner or Admin. A developer role is not enough. */
export function canManageModuleApi(actor: Pick<ApiActor, "role" | "isOwner">): boolean {
  const role = actor.role.trim().toLowerCase();
  return actor.isOwner || role === "owner" || role === "admin";
}

/** Me, CROKPIT, and Sandbox stay on the menu. Every other turned-off module is hidden. */
export function moduleHiddenFromMenu(moduleId: string, disabled: ReadonlySet<string>): boolean {
  if (STATUS_LOCKED.has(moduleId)) return false;
  return disabled.has(moduleId);
}

type KeyRow = {
  id: string;
  shop_id: string;
  key_hash: string;
  modules: string;
  can_write: boolean;
  expires_at: string | null;
  revoked_at: string | null;
};

export type ApiCredential = {
  id: string;
  shopId: string;
  modules: string[];
  canWrite: boolean;
};

const DUMMY_HASH = createHash("sha256").update("missing-module-api-key").digest("hex");

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

function hashesMatch(stored: string, plaintext: string): boolean {
  const a = Buffer.from(stored);
  const b = Buffer.from(hashApiKey(plaintext));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function parseModuleList(raw: string): string[] {
  return [...new Set(raw.split(",").map((part) => part.trim()).filter(Boolean))];
}

/** Read the bearer. A value that only appears in the URL is refused. */
export function bearerFromRequest(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  const value = match?.[1] ?? "";
  if (!value) return null;
  const url = new URL(request.url);
  if (url.search.includes(value) || url.pathname.includes(value)) return null;
  return value;
}

export async function credentialFromBearer(q: Q, bearer: string | null, now = Date.now()): Promise<ApiCredential | null> {
  if (!bearer || !bearer.startsWith("crok_") || bearer.length < 12) {
    hashesMatch(DUMMY_HASH, bearer || "crok_missing");
    return null;
  }
  const prefix = bearer.slice(0, 12);
  const rows = await q<KeyRow>(
    `select id, shop_id, key_hash, modules, can_write, expires_at, revoked_at
       from api_key where prefix = $1`,
    [prefix],
  );
  const row = rows[0];
  if (!row || !hashesMatch(row.key_hash, bearer)) {
    hashesMatch(DUMMY_HASH, bearer);
    return null;
  }
  if (row.revoked_at) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return null;
  return {
    id: row.id,
    shopId: row.shop_id,
    modules: parseModuleList(row.modules),
    canWrite: row.can_write === true,
  };
}

export async function moduleEnabled(q: Q, shopId: string, moduleId: string): Promise<boolean> {
  const rows = await q<{ enabled: boolean }>(
    `select enabled from shop_module_entitlement where shop_id = $1 and module_id = $2`,
    [shopId, moduleId],
  );
  if (!rows.length) return true;
  return rows[0]!.enabled === true;
}

export async function disabledModuleIds(q: Q, shopId: string): Promise<string[]> {
  const rows = await q<{ module_id: string }>(
    `select module_id from shop_module_entitlement where shop_id = $1 and enabled = false`,
    [shopId],
  );
  return rows.map((row) => row.module_id);
}

const MANAGE_DENIED = "Only an owner or an admin can do that.";

export async function createApiKey(
  q: Q,
  actor: ApiActor,
  grantId: string,
  env: Record<string, string | undefined>,
): Promise<{ id: string; prefix: string; key: string }> {
  if (!canManageModuleApi(actor)) throw new Error(MANAGE_DENIED);
  const raw = randomBytes(32).toString("base64url");
  const key = `crok_${raw}`;
  const prefix = key.slice(0, 12);
  const id = `key_${randomBytes(8).toString("hex")}`;
  const done = await commitMajorStep(
    q,
    actor.userId,
    "api.key",
    grantId,
    env,
    actor.shopId,
    async () => {
      await q(
        `insert into api_key (id, shop_id, prefix, key_hash, modules, can_write, created_by)
         values ($1, $2, $3, $4, $5, false, $6)`,
        [id, actor.shopId, prefix, hashApiKey(key), ESTIMATE_MODULE, actor.userId],
      );
      return { id, prefix, key };
    },
  );
  return done.value;
}

export async function setModuleEnabled(
  q: Q,
  actor: ApiActor,
  moduleId: string,
  enabled: boolean,
  grantId: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  if (!canManageModuleApi(actor)) throw new Error(MANAGE_DENIED);
  const id = moduleId.trim();
  if (!MODULE_REGISTRY.some((mod) => mod.id === id)) throw new Error("That module is not on this install.");
  if (id === "me" || id === "crok") throw new Error("That module stays on.");
  await commitMajorStep(
    q,
    actor.userId,
    "module.switch",
    grantId,
    env,
    `${actor.shopId}:${id}`,
    async () => {
      await q(
        `insert into shop_module_entitlement (shop_id, module_id, enabled, changed_by, changed_at)
         values ($1, $2, $3, $4, now())
         on conflict (shop_id, module_id)
         do update set enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = now()`,
        [actor.shopId, id, enabled, actor.userId],
      );
    },
  );
}

export async function recordApiAudit(
  q: Q,
  row: { shopId: string; credentialId: string; method: string; pathTemplate: string; status: number },
): Promise<void> {
  await q(
    `insert into api_audit (shop_id, credential_id, module_id, method, path_template, status)
     values ($1, $2, $3, $4, $5, $6)`,
    [row.shopId, row.credentialId, ESTIMATE_MODULE, row.method, row.pathTemplate, row.status],
  );
}
