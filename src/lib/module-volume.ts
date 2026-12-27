import { cfAccessHeaders } from "./cf-access.ts";
import type { Sql } from "./db.ts";
import {
  databaseOnlyMessage,
  expectedDataset,
  fileModule,
  moduleLabel,
  moduleSavesFiles,
  volumeNotReadyMessage,
  volumeRequiredMessage,
  volumeWritable,
} from "./module-files.ts";
import { requireCleanUpload } from "./file-scan.ts";
import { datasetFitsInstall, readVolumeEnvironment } from "./volume-environment.ts";
import { recordFileDelete } from "./file-delete-audit.ts";
import {
  classifyExpiry,
  expirySidecarText,
  noExpiry,
  sweepKeeps,
  type VolumeExpiry,
} from "./file-expiry.ts";
import {
  assertSameShop,
  cleanObjectId,
  copyVerified,
  expiryRequestHeaders,
  fileDeleteHeaders,
  newObjectId,
  sha256Hex,
  volumeRequestHeaders,
  type VolumeEndpoint,
} from "./module-volume-core.ts";

export {
  canonicalDataset,
  databaseOnlyMessage,
  databaseOnlyModuleIds,
  expectedDataset,
  fileModule,
  FILE_MODULES,
  moduleForDiskKey,
  moduleForDocument,
  moduleForShelf,
  moduleSavesFiles,
  volumeRequiredMessage,
} from "./module-files.ts";
export { assertSameShop } from "./module-volume-core.ts";

/** A shop-scoped query (AI) can resolve a volume without opening a second connection. */
export function sqlFromQuery(q: (text: string, params?: unknown[]) => Promise<unknown[]>): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = <T>(text: string, params?: unknown[]) => q(text, params) as Promise<T[]>;
  return sql;
}

export class ModuleVolumeError extends Error {
  moduleId: string;
  dataset: string;
  constructor(moduleId: string, message = volumeRequiredMessage(moduleId)) {
    super(message);
    this.name = "ModuleVolumeError";
    this.moduleId = moduleId;
    this.dataset = expectedDataset(moduleId);
  }
}

export type VolumeBinding = {
  volumeId: number;
  name: string;
  dataset: string;
  mountPath: string;
  status: string;
  moduleId: string;
};

type VolumeRow = {
  id: number;
  name: string;
  dataset: string;
  mount_path: string;
  status: string;
};

/**
 * Test double for the files host. Production leaves this unset and uses HTTP.
 * A missing volume still throws. This never writes to the app host disk.
 */
export type VolumeHost = {
  /** Missing expiry means no sidecar. retain is the only time-based delete. */
  put(target: VolumeEndpoint, id: string, bytes: Buffer, expiry?: VolumeExpiry): Promise<void>;
  get(target: VolumeEndpoint, id: string): Promise<Buffer | null>;
  delete?(target: VolumeEndpoint, id: string): Promise<void>;
  /** Clear any sidecar on an object that is already stored. Does not invent bytes. */
  keep?(target: VolumeEndpoint, id: string): Promise<void>;
};

export type { VolumeExpiry } from "./file-expiry.ts";
export { configuredRetention, noExpiry } from "./file-expiry.ts";

let installedHost: VolumeHost | null = null;

export function installVolumeHost(host: VolumeHost | null): void {
  installedHost = host;
}

export function memoryVolumeHost(): VolumeHost & {
  store: Map<string, Buffer>;
  /** Sidecar text. Absent means no expiry. */
  expiry: Map<string, string>;
  deletes: { actor: string; reason: string; key: string }[];
  sidecarOf(target: Pick<VolumeEndpoint, "dataset" | "shopId">, id: string): string | undefined;
  plantSidecar(target: Pick<VolumeEndpoint, "dataset" | "shopId">, id: string, text: string): void;
  sweep(nowSec: number, referenced?: ReadonlySet<string>): number;
} {
  const store = new Map<string, Buffer>();
  const expiry = new Map<string, string>();
  const deletes: { actor: string; reason: string; key: string }[] = [];
  const key = (target: Pick<VolumeEndpoint, "dataset" | "shopId">, id: string) => `${target.dataset}\0${target.shopId}\0${id}`;
  return {
    store,
    expiry,
    deletes,
    async put(target, id, bytes, expiryMark) {
      const k = key(target, id);
      store.set(k, Buffer.from(bytes));
      const text = expirySidecarText(expiryMark ?? noExpiry());
      if (text) expiry.set(k, text);
      else expiry.delete(k);
    },
    async get(target, id) {
      const hit = store.get(key(target, id));
      return hit ? Buffer.from(hit) : null;
    },
    async delete(target, id) {
      store.delete(key(target, id));
      expiry.delete(key(target, id));
      deletes.push({ actor: "app", reason: "explicit", key: id });
    },
    async keep(target, id) {
      // The files host makes an empty object when the id is missing; the caller then sees a mismatch.
      const k = key(target, id);
      if (!store.has(k)) store.set(k, Buffer.alloc(0));
      expiry.delete(k);
    },
    sidecarOf(target, id) {
      return expiry.get(key(target, id));
    },
    plantSidecar(target, id, text) {
      expiry.set(key(target, id), text);
    },
    /** Same rule as sweep() in scripts/files-host-inbox.py. */
    sweep(nowSec, referenced = new Set()) {
      let n = 0;
      for (const [k, text] of [...expiry]) {
        const id = k.split("\0").at(-1) ?? "";
        const marked = referenced.has(k) || referenced.has(id);
        if (sweepKeeps(classifyExpiry(text), nowSec, marked)) continue;
        store.delete(k);
        expiry.delete(k);
        deletes.push({ actor: "files-host-sweep", reason: "retain-expired", key: id });
        n += 1;
      }
      return n;
    },
  };
}

function filesHostBase(): { url: string; token: string } {
  const token = (process.env.FILES_HOST_TOKEN || "").trim();
  if (!token) {
    throw new Error("Files host token is not set on the desk. Files are not written to the app host disk.");
  }
  const url = (process.env.FILES_HOST_URL || "https://files.crok.us.com").replace(/\/$/, "");
  return { url, token };
}

function endpoint(binding: VolumeBinding, shopId: string): VolumeEndpoint {
  const host = installedHost ? { url: "", token: "" } : filesHostBase();
  return {
    url: host.url,
    token: host.token,
    dataset: binding.dataset,
    shopId,
    volumeId: binding.volumeId,
  };
}

async function putDrop(target: VolumeEndpoint, id: string, bytes: Buffer): Promise<void> {
  if (installedHost) {
    await installedHost.put(target, id, bytes, noExpiry());
    return;
  }
  const clean = cleanObjectId(id);
  const res = await fetch(`${target.url}/drop/${clean}`, {
    method: "PUT",
    headers: {
      ...volumeRequestHeaders(target, cfAccessHeaders()),
      "x-drop-offset": "0",
      ...expiryRequestHeaders(noExpiry()),
      "content-type": "application/octet-stream",
    },
    body: new Uint8Array(bytes),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 180);
    throw new Error(`File host refused the copy (${res.status}${detail ? `: ${detail}` : ""}).`);
  }
}

async function getDrop(target: VolumeEndpoint, id: string): Promise<Buffer | null> {
  if (installedHost) return installedHost.get(target, id);
  const res = await fetch(`${target.url}/drop/${cleanObjectId(id)}`, {
    headers: volumeRequestHeaders(target, cfAccessHeaders()),
  });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new Error(`File host refused the read (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

function asBinding(moduleId: string, row: VolumeRow): VolumeBinding {
  return {
    volumeId: Number(row.id),
    name: row.name,
    dataset: row.dataset,
    mountPath: row.mount_path,
    status: row.status,
    moduleId,
  };
}

/**
 * The module's assigned volume. Refuses when none is assigned or the record
 * is not adopted or ready. Does not fall back to the app host disk.
 */
export async function requireModuleVolume(sql: Sql, moduleId: string, feature?: string): Promise<VolumeBinding> {
  if (!moduleSavesFiles(moduleId)) throw new Error(databaseOnlyMessage(moduleId));
  const env = readVolumeEnvironment();
  if (!env.ok) throw new Error(env.detail);
  const rows = await sql.query<VolumeRow>(
    `select v.id, v.name, v.dataset, v.mount_path, v.status
       from company_module_volume m
       join storage_volume v on v.id = m.volume_id
      where m.module_id = $1 and v.status <> 'retired'
      order by case when v.status in ('ready', 'adopted') then 0 else 1 end, v.id`,
    [moduleId],
  );
  const fitting = rows.filter((row) => datasetFitsInstall(row.dataset, env));
  const row = fitting.find((item) => volumeWritable(item.status));
  if (row?.dataset.trim()) return asBinding(moduleId, row);
  if (fitting[0]) {
    throw new ModuleVolumeError(
      moduleId,
      volumeNotReadyMessage(
        moduleId,
        fitting[0].dataset || expectedDataset(moduleId, "knox", env.prefix),
        fitting[0].status,
        feature,
      ),
    );
  }
  const wrong = rows.find((item) => !datasetFitsInstall(item.dataset, env));
  if (wrong) {
    const label = moduleLabel(moduleId);
    const named =
      feature && feature !== label
        ? `${feature} cannot save a file. The ${label} module is mapped to ${wrong.dataset}`
        : `${label} is mapped to ${wrong.dataset}`;
    throw new Error(`${named}, which is outside ${env.prefix}. Nothing was written.`);
  }
  throw new ModuleVolumeError(moduleId, volumeRequiredMessage(moduleId, feature, env.prefix));
}

/** A volume already stored on a file row, including after it is unmapped. */
export async function volumeById(sql: Sql, volumeId: number, moduleId: string): Promise<VolumeBinding> {
  const rows = await sql.query<VolumeRow>(
    `select id, name, dataset, mount_path, status from storage_volume where id = $1`,
    [volumeId],
  );
  const row = rows[0];
  if (!row || !row.dataset.trim()) {
    throw new ModuleVolumeError(moduleId, volumeRequiredMessage(moduleId));
  }
  return asBinding(moduleId, row);
}

export type DropTarget = VolumeEndpoint & { moduleId: string };

/** Where a new or continued upload for this module and shop must go. */
export async function volumeDropTarget(sql: Sql, moduleId: string, shopId: string, feature?: string): Promise<DropTarget> {
  const shop = shopId.trim();
  if (!shop) throw new Error("A file needs a shop.");
  const binding = await requireModuleVolume(sql, moduleId, feature);
  return { ...endpoint(binding, shop), moduleId };
}

export async function volumeTargetForRow(
  sql: Sql,
  opts: { moduleId: string; volumeId: number; shopId: string },
): Promise<DropTarget> {
  const shop = opts.shopId.trim();
  if (!shop) throw new Error("That file has no shop.");
  const binding = await volumeById(sql, opts.volumeId, opts.moduleId);
  return { ...endpoint(binding, shop), moduleId: opts.moduleId };
}

export async function putDropSlice(
  target: DropTarget,
  id: string,
  bytes: Buffer,
  offset: number,
  expiry: VolumeExpiry = noExpiry(),
): Promise<void> {
  const clean = cleanObjectId(id);
  if (installedHost) {
    if (offset === 0) {
      await installedHost.put(target, clean, bytes, expiry);
      return;
    }
    const prev = (await installedHost.get(target, clean)) ?? Buffer.alloc(0);
    const next = Buffer.alloc(Math.max(prev.length, offset + bytes.length));
    prev.copy(next);
    bytes.copy(next, offset);
    await installedHost.put(target, clean, next, expiry);
    return;
  }
  const res = await fetch(`${target.url}/drop/${clean}`, {
    method: "PUT",
    headers: {
      ...volumeRequestHeaders(target, cfAccessHeaders()),
      "x-drop-offset": String(offset),
      ...expiryRequestHeaders(expiry),
      "content-type": "application/octet-stream",
    },
    body: new Uint8Array(bytes),
  });
  if (!res.ok) throw new Error(`File host refused the piece (${res.status}).`);
}

/**
 * A staged upload becomes a kept file. Clears any sidecar: a zero-byte PUT at
 * offset 0 leaves the bytes alone on the files host. Then reads the object
 * back and checks it against the bytes the caller already verified, so a file
 * that is missing is an error, not an empty file under a live row.
 * Call this before inserting the row.
 */
export async function keepVolumeFile(
  sql: Sql,
  opts: { moduleId: string; volumeId: number; shopId: string; id: string; bytes: Buffer },
): Promise<void> {
  const target = await volumeTargetForRow(sql, opts);
  const id = cleanObjectId(opts.id);
  if (installedHost) {
    if (installedHost.keep) await installedHost.keep(target, id);
  } else {
    const res = await fetch(`${target.url}/drop/${id}`, {
      method: "PUT",
      headers: {
        ...volumeRequestHeaders(target, cfAccessHeaders()),
        "x-drop-offset": "0",
        ...expiryRequestHeaders(noExpiry()),
        "content-type": "application/octet-stream",
      },
      body: new Uint8Array(0),
    });
    if (!res.ok) throw new Error(`File host refused to keep the file (${res.status}).`);
  }
  const back = await getDrop(target, id);
  if (!copyVerified(opts.bytes, back)) {
    // An empty object here is the one the zero-byte PUT just made for a missing id.
    if (back && back.length === 0 && opts.bytes.length > 0) {
      if (installedHost?.delete) await installedHost.delete(target, id);
      else if (!installedHost) {
        await fetch(`${target.url}/drop/${id}`, {
          method: "DELETE",
          headers: {
            ...volumeRequestHeaders(target, cfAccessHeaders()),
            ...fileDeleteHeaders("keep", "missing-upload"),
          },
        }).catch(() => undefined);
        await recordFileDelete(sql, { shopId: opts.shopId, actor: "keep", reason: "missing-upload", key: id });
      }
    }
    throw new Error("The uploaded file is no longer on the volume. Upload it again.");
  }
}

/**
 * Write a whole file onto the module volume and read it back.
 * Throws when the checksum does not match. Callers delete the source only after this returns.
 */
export async function putModuleFile(
  sql: Sql,
  opts: { moduleId: string; shopId: string; bytes: Buffer; id?: string; feature?: string; scan?: boolean },
): Promise<{ volumeId: number; dataset: string; id: string; sha256: string }> {
  // Leaving the scan off is only for a backfill of bytes already in the shop, or a sealed
  // copy whose plaintext was scanned with requireCleanUpload in the same call.
  if (opts.scan !== false) await requireCleanUpload(opts.bytes);
  const target = await volumeDropTarget(sql, opts.moduleId, opts.shopId, opts.feature);
  const id = cleanObjectId(opts.id ?? newObjectId(fileModule(opts.moduleId)?.datasetName ?? opts.moduleId));
  await putDrop(target, id, opts.bytes);
  const back = await getDrop(target, id);
  if (!copyVerified(opts.bytes, back)) {
    throw new Error("The volume copy did not match. Nothing was removed from the original place.");
  }
  return { volumeId: target.volumeId, dataset: target.dataset, id, sha256: sha256Hex(opts.bytes) };
}

/** Read a file that already lives on a volume. Another shop is refused before the host is called. */
export async function getModuleFile(
  sql: Sql,
  opts: {
    moduleId: string;
    volumeId: number;
    shopId: string;
    callerShopId: string;
    id: string;
    bypass?: boolean;
    /** Prefix the bytes were written under, when it is not shopId. */
    storageShopId?: string;
  },
): Promise<Buffer> {
  assertSameShop(opts.shopId, opts.callerShopId, opts.bypass === true);
  const storageShopId = (opts.storageShopId ?? opts.shopId).trim();
  const target = await volumeTargetForRow(sql, { ...opts, shopId: storageShopId });
  const bytes = await getDrop(target, opts.id);
  if (!bytes) throw new Error("That file is not on the volume.");
  return bytes;
}

/** Best-effort delete of one object. A missing object is not an error. */
export async function deleteModuleFile(
  sql: Sql,
  opts: {
    moduleId: string;
    volumeId: number;
    shopId: string;
    callerShopId: string;
    id: string;
    actor?: string;
    reason?: string;
    storageShopId?: string;
  },
): Promise<void> {
  assertSameShop(opts.shopId, opts.callerShopId, false);
  const storageShopId = (opts.storageShopId ?? opts.shopId).trim();
  const target = await volumeTargetForRow(sql, { ...opts, shopId: storageShopId });
  const id = cleanObjectId(opts.id);
  const actor = opts.actor?.trim() || "app";
  const reason = opts.reason?.trim() || "explicit";
  await recordFileDelete(sql, { shopId: opts.shopId, actor, reason, key: id });
  if (installedHost?.delete) {
    await installedHost.delete(target, id);
    return;
  }
  if (installedHost) return;
  await fetch(`${target.url}/drop/${id}`, {
    method: "DELETE",
    headers: {
      ...volumeRequestHeaders(target, cfAccessHeaders()),
      ...fileDeleteHeaders(actor, reason),
    },
  }).catch(() => undefined);
}

export type SealedBlobs = {
  put(key: string, sealed: string): Promise<void>;
  get(key: string): Promise<string | null>;
};

/** Sealed text (AI images, resume ciphertext) stored as bytes on the module volume. */
export async function requireSealedStore(sql: Sql, moduleId: string, shopId: string): Promise<SealedBlobs> {
  const target = await volumeDropTarget(sql, moduleId, shopId);
  return {
    async put(key, sealed) {
      const id = cleanObjectId(key);
      const bytes = Buffer.from(sealed, "utf8");
      await putDrop(target, id, bytes);
      const back = await getDrop(target, id);
      if (!copyVerified(bytes, back)) throw new Error("The volume copy did not match. Nothing was removed from the original place.");
    },
    async get(key) {
      const buf = await getDrop(target, cleanObjectId(key));
      return buf ? buf.toString("utf8") : null;
    },
  };
}

export async function sealedStoreOrNull(sql: Sql, moduleId: string, shopId: string): Promise<SealedBlobs | null> {
  try {
    return await requireSealedStore(sql, moduleId, shopId);
  } catch (err) {
    if (err instanceof ModuleVolumeError) return null;
    throw err;
  }
}
