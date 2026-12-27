import { cfAccessHeaders } from "./cf-access.ts";
import type { Sql } from "./db.ts";
import { UPLOAD_CHUNK_BYTES } from "./file-b64.ts";
import { requireCleanUpload } from "./file-scan.ts";
import { expectedDataset } from "./module-files.ts";
import { getModuleFile, putDropSlice, putModuleFile, volumeDropTarget } from "./module-volume.ts";
import { cleanObjectId, newObjectId, sha256Hex, volumeRequestHeaders } from "./module-volume-core.ts";
import { readVolumeEnvironment } from "./volume-environment.ts";
import { STARTER_SOFTWARE } from "./software-catalog.ts";
import {
  asCategory,
  asLicense,
  asPlatform,
  assertCanManageSoftware,
  assertSoftwareSize,
  SOFTWARE_MAX_BYTES,
  SOFTWARE_TOO_BIG,
  canManageSoftware,
  canSeeSoftwareItem,
  canSeeSoftwareLog,
  cleanHomepage,
  cleanSoftwareFilename,
  type SoftwareActor,
  type SoftwareDesk,
  type SoftwareDraft,
  type SoftwareFileView,
  type SoftwareItemView,
  type SoftwareLogView,
} from "./software-core.ts";
import {
  assertOfficialRedirect,
  CHECKSUM_MATCHED,
  CHECKSUM_MISMATCH,
  CHECKSUM_UNAVAILABLE,
  checksumStatus,
  FETCH_REFUSED,
  officialFetchHosts,
  planOfficialDownload,
  type PlannedDownload,
} from "./software-fetch.ts";

const ROLE_SLUG = /^[a-z0-9][a-z0-9_-]{0,39}$/;

type ItemRow = {
  id: number;
  slug: string;
  name: string;
  vendor: string;
  platform: string;
  version: string;
  category: string;
  license_kind: string;
  license_name: string;
  homepage_url: string;
  description: string;
  notes: string;
  status: string;
};

type FileRow = {
  id: number;
  item_id: number;
  filename: string;
  size_bytes: number | string;
  sha256: string;
  volume_id: number | null;
  volume_key: string | null;
  uploaded_by: string;
  uploaded_at: string | Date;
  checksum_note: string;
};

function iso(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function num(value: number | string): number {
  return typeof value === "number" ? value : Number(value);
}

async function discardSoftwareObject(
  target: { url: string; token: string; dataset: string; shopId: string; volumeId: number },
  id: string,
): Promise<void> {
  if (!target.url) return;
  const headers = volumeRequestHeaders(
    { url: target.url, token: target.token, dataset: target.dataset, shopId: target.shopId, volumeId: target.volumeId },
    cfAccessHeaders(),
  );
  await fetch(`${target.url}/drop/${cleanObjectId(id)}`, { method: "DELETE", headers }).catch(() => undefined);
}

async function followOfficial(start: URL, planned: PlannedDownload, fetchImpl: typeof fetch): Promise<Response> {
  let current = start;
  for (let hop = 0; hop < 5; hop += 1) {
    const res = await fetchImpl(current, {
      redirect: "manual",
      headers: { "user-agent": "CROK", accept: "*/*" },
      signal: AbortSignal.timeout(120_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(FETCH_REFUSED);
      const next = new URL(loc, current);
      assertOfficialRedirect(planned.slug, next.toString(), planned.fromGithub);
      current = next;
      continue;
    }
    if (!res.ok) throw new Error(`The official host refused the download (${res.status}).`);
    return res;
  }
  throw new Error(FETCH_REFUSED);
}

async function readCapped(res: Response): Promise<Buffer> {
  const advertised = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(advertised) && advertised > SOFTWARE_MAX_BYTES) throw new Error(SOFTWARE_TOO_BIG);
  const reader = res.body?.getReader();
  if (!reader) throw new Error("The official host returned an empty file.");
  const parts: Buffer[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    const chunk = Buffer.from(next.value);
    total += chunk.length;
    if (total > SOFTWARE_MAX_BYTES) throw new Error(SOFTWARE_TOO_BIG);
    parts.push(chunk);
  }
  if (!total) throw new Error("The official host returned an empty file.");
  return Buffer.concat(parts);
}

async function textIfSmall(res: Response): Promise<string | null> {
  if (!res.ok) return null;
  const text = await res.text();
  if (text.length > 256_000) return null;
  return text;
}

async function lookupPublishedChecksum(planned: PlannedDownload, fetchImpl: typeof fetch): Promise<string | null> {
  if (planned.github) {
    const { owner, repo, tag, file } = planned.github;
    const api = `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`;
    const res = await fetchImpl(api, {
      redirect: "manual",
      headers: { accept: "application/vnd.github+json", "user-agent": "CROK" },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) {
      const body = (await res.json()) as { assets?: { name?: string; digest?: string }[] };
      const asset = (body.assets ?? []).find((row) => row.name === file);
      if (typeof asset?.digest === "string" && asset.digest.toLowerCase().startsWith("sha256:")) return asset.digest;
    }
  }
  const fileUrl = planned.url;
  const sibling = new URL(fileUrl.toString());
  sibling.pathname = `${fileUrl.pathname}.sha256`;
  const named = await textIfSmall(await followOfficial(sibling, planned, fetchImpl).catch(() => new Response("", { status: 404 })));
  if (named && checksumStatus(named, "0".repeat(64)) !== "unavailable") return named;
  const sums = new URL(fileUrl.toString());
  const slash = sums.pathname.lastIndexOf("/");
  sums.pathname = `${slash >= 0 ? sums.pathname.slice(0, slash) : ""}/SHA256SUMS`;
  return textIfSmall(await followOfficial(sums, planned, fetchImpl).catch(() => new Response("", { status: 404 })));
}

export async function downloadOfficialRelease(opts: {
  slug: string;
  url: string;
  fetchImpl?: typeof fetch;
}): Promise<{ bytes: Buffer; checksumNote: string }> {
  const planned = planOfficialDownload(opts.slug, opts.url);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await followOfficial(planned.url, planned, fetchImpl);
  const bytes = await readCapped(res);
  assertSoftwareSize(bytes.length);
  const published = await lookupPublishedChecksum(planned, fetchImpl).catch(() => null);
  const status = checksumStatus(published, sha256Hex(bytes));
  if (status === "mismatch") throw new Error(CHECKSUM_MISMATCH);
  return { bytes, checksumNote: status === "match" ? CHECKSUM_MATCHED : CHECKSUM_UNAVAILABLE };
}

/** Scan, then store. A staged upload was already written in pieces and is not listed until this returns. */
export async function acceptSoftwareBytes(
  sql: Sql,
  opts: {
    actor: SoftwareActor;
    shopId: string;
    userId: string;
    itemId: number;
    filename: string;
    bytes: Buffer;
    checksumNote?: string;
    staged?: { volumeId: number; volumeKey: string };
  },
): Promise<{ fileId: number; sha256: string }> {
  assertCanManageSoftware(opts.actor);
  assertSoftwareSize(opts.bytes.length);
  const filename = cleanSoftwareFilename(opts.filename);
  const item = await sql.query<{ id: number }>(
    `select id from software_item where id = $1 and shop_id = $2`,
    [opts.itemId, opts.shopId],
  );
  if (!item[0]) throw new Error("That software entry was not found.");
  await requireCleanUpload(opts.bytes, filename);
  const sha256 = sha256Hex(opts.bytes);
  let volumeId: number;
  let volumeKey: string;
  if (opts.staged) {
    volumeId = opts.staged.volumeId;
    volumeKey = cleanObjectId(opts.staged.volumeKey);
  } else {
    const put = await putModuleFile(sql, { moduleId: "software", shopId: opts.shopId, bytes: opts.bytes });
    volumeId = put.volumeId;
    volumeKey = put.id;
  }
  const rows = await sql.query<{ id: number }>(
    `insert into software_file (
       shop_id, item_id, filename, size_bytes, sha256, volume_id, volume_key, uploaded_by, checksum_note
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning id`,
    [
      opts.shopId,
      opts.itemId,
      filename,
      opts.bytes.length,
      sha256,
      volumeId,
      volumeKey,
      opts.userId,
      (opts.checksumNote ?? "").slice(0, 200),
    ],
  );
  return { fileId: Number(rows[0]?.id), sha256 };
}

export async function ensureSoftwareCatalog(sql: Sql, shopId: string, userId: string): Promise<void> {
  const marked = await sql.query<{ shop_id: string }>(
    `select shop_id from software_catalog_seed where shop_id = $1`,
    [shopId],
  );
  if (marked[0]) return;
  for (const item of STARTER_SOFTWARE) {
    await sql.query(
      `insert into software_item (
         shop_id, slug, name, vendor, platform, version, category, license_kind, license_name,
         homepage_url, description, notes, status, created_by
       ) values ($1, $2, $3, $4, $5, '', $6, $7, $8, $9, $10, '', 'current', $11)
       on conflict (shop_id, slug) where slug <> '' do nothing`,
      [
        shopId,
        item.slug,
        item.name,
        item.vendor,
        item.platform,
        item.category,
        item.licenseKind,
        item.licenseName,
        item.homepageUrl,
        item.description,
        userId || "catalog",
      ],
    );
  }
  await sql.query(
    `insert into software_catalog_seed (shop_id) values ($1) on conflict (shop_id) do nothing`,
    [shopId],
  );
}

async function volumeView(sql: Sql, shopId: string): Promise<SoftwareDesk["volume"]> {
  const env = readVolumeEnvironment();
  const dataset = expectedDataset("software", "knox", env.ok ? env.prefix : undefined);
  try {
    const binding = await volumeDropTarget(sql, "software", shopId);
    return { ready: true, dataset: binding.dataset, message: "" };
  } catch (err) {
    const message = err instanceof Error ? err.message : "No volume";
    return { ready: false, dataset, message };
  }
}

export async function loadSoftwareDesk(sql: Sql, actor: SoftwareActor, shopId: string, userId: string): Promise<SoftwareDesk> {
  await ensureSoftwareCatalog(sql, shopId, userId);
  const items = await sql.query<ItemRow>(
    `select id, slug, name, vendor, platform, version, category, license_kind, license_name,
            homepage_url, description, notes, status
       from software_item where shop_id = $1 order by name, id`,
    [shopId],
  );
  const ids = items.map((row) => Number(row.id));
  const roleRows = ids.length
    ? await sql.query<{ item_id: number; role_slug: string }>(
        `select item_id, role_slug from software_item_role where item_id = any($1::bigint[])`,
        [ids],
      )
    : [];
  const fileRows = ids.length
    ? await sql.query<FileRow>(
        `select id, item_id, filename, size_bytes, sha256, volume_id, volume_key, uploaded_by, uploaded_at, checksum_note
           from software_file where shop_id = $1 and item_id = any($2::bigint[])
          order by uploaded_at, id`,
        [shopId, ids],
      )
    : [];
  const rolesByItem = new Map<number, string[]>();
  for (const row of roleRows) {
    const list = rolesByItem.get(Number(row.item_id)) ?? [];
    list.push(row.role_slug);
    rolesByItem.set(Number(row.item_id), list);
  }
  const filesByItem = new Map<number, SoftwareFileView[]>();
  for (const row of fileRows) {
    const list = filesByItem.get(Number(row.item_id)) ?? [];
    list.push({
      id: Number(row.id),
      filename: row.filename,
      sizeBytes: num(row.size_bytes),
      sha256: row.sha256,
      uploadedBy: row.uploaded_by,
      uploadedAt: iso(row.uploaded_at),
      checksumNote: row.checksum_note ?? "",
    });
    filesByItem.set(Number(row.item_id), list);
  }
  const visible: SoftwareItemView[] = [];
  for (const row of items) {
    const roles = rolesByItem.get(Number(row.id)) ?? [];
    if (!canSeeSoftwareItem(actor, { licenseKind: row.license_kind, roles })) continue;
    const platform = asPlatform(row.platform);
    const category = asCategory(row.category);
    const licenseKind = asLicense(row.license_kind);
    visible.push({
      id: Number(row.id),
      slug: row.slug,
      name: row.name,
      vendor: row.vendor,
      platform,
      version: row.version,
      category,
      licenseKind,
      licenseName: row.license_name,
      homepageUrl: row.homepage_url,
      description: row.description,
      notes: row.notes,
      status: row.status === "archived" ? "archived" : "current",
      roles,
      files: filesByItem.get(Number(row.id)) ?? [],
      canFetch: Boolean(row.slug && officialFetchHosts(row.slug)),
    });
  }
  let roles: SoftwareDesk["roles"] = [];
  if (canManageSoftware(actor)) {
    roles = await sql.query<SoftwareDesk["roles"][number]>(
      `select slug, label from shop_roles where shop_id = $1 order by label, slug`,
      [shopId],
    );
  }
  let log: SoftwareLogView[] = [];
  if (canSeeSoftwareLog(actor)) {
    const rows = await sql.query<{ id: number; item_name: string; filename: string; user_id: string; downloaded_at: string | Date }>(
      `select id, item_name, filename, user_id, downloaded_at
         from software_download where shop_id = $1
        order by downloaded_at desc, id desc limit 50`,
      [shopId],
    );
    log = rows.map((row) => ({
      id: Number(row.id),
      itemName: row.item_name,
      filename: row.filename,
      userId: row.user_id,
      downloadedAt: iso(row.downloaded_at),
    }));
  }
  return {
    canManage: canManageSoftware(actor),
    canSeeLog: canSeeSoftwareLog(actor),
    volume: await volumeView(sql, shopId),
    items: visible,
    roles,
    log,
  };
}

async function knownRoles(sql: Sql, shopId: string, roles: readonly string[]): Promise<string[]> {
  const clean = [...new Set(roles.map((role) => role.trim().toLowerCase()).filter((role) => ROLE_SLUG.test(role)))];
  if (!clean.length) return [];
  const rows = await sql.query<{ slug: string }>(
    `select slug from shop_roles where shop_id = $1 and slug = any($2::text[])`,
    [shopId, clean],
  );
  if (rows.length !== clean.length) throw new Error("That role is not on this shop.");
  return rows.map((row) => row.slug);
}

export async function saveSoftwareItem(
  sql: Sql,
  actor: SoftwareActor,
  shopId: string,
  userId: string,
  draft: SoftwareDraft,
): Promise<{ id: number }> {
  assertCanManageSoftware(actor);
  const name = draft.name.trim();
  if (!name || name.length > 120) throw new Error("Name is required.");
  const platform = asPlatform(draft.platform);
  const category = asCategory(draft.category);
  const licenseKind = asLicense(draft.licenseKind);
  const licenseName = licenseKind === "open_source" ? draft.licenseName.trim().slice(0, 80) : "";
  if (licenseKind === "open_source" && !licenseName) throw new Error("Open source needs the license name.");
  const roles = licenseKind === "licensed" ? await knownRoles(sql, shopId, draft.roles) : [];
  const homepage = cleanHomepage(draft.homepageUrl);
  const vendor = draft.vendor.trim().slice(0, 120);
  const version = draft.version.trim().slice(0, 80);
  const description = draft.description.trim().slice(0, 500);
  const notes = draft.notes.trim().slice(0, 2000);
  let id = draft.id;
  if (id != null) {
    const own = await sql.query<{ id: number }>(
      `update software_item set
         name = $3, vendor = $4, platform = $5, version = $6, category = $7, license_kind = $8,
         license_name = $9, homepage_url = $10, description = $11, notes = $12, updated_at = now()
       where id = $1 and shop_id = $2
       returning id`,
      [id, shopId, name, vendor, platform, version, category, licenseKind, licenseName, homepage, description, notes],
    );
    if (!own[0]) throw new Error("That software entry was not found.");
    await sql.query(`delete from software_item_role where item_id = $1`, [id]);
  } else {
    const created = await sql.query<{ id: number }>(
      `insert into software_item (
         shop_id, slug, name, vendor, platform, version, category, license_kind, license_name,
         homepage_url, description, notes, status, created_by
       ) values ($1, '', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'current', $12)
       returning id`,
      [shopId, name, vendor, platform, version, category, licenseKind, licenseName, homepage, description, notes, userId],
    );
    id = Number(created[0]?.id);
  }
  for (const role of roles) {
    await sql.query(`insert into software_item_role (item_id, role_slug) values ($1, $2)`, [id, role]);
  }
  return { id: Number(id) };
}

export async function setSoftwareStatus(
  sql: Sql,
  actor: SoftwareActor,
  shopId: string,
  itemId: number,
  status: "current" | "archived",
): Promise<void> {
  assertCanManageSoftware(actor);
  const rows = await sql.query<{ id: number }>(
    `update software_item set status = $3, updated_at = now() where id = $1 and shop_id = $2 returning id`,
    [itemId, shopId, status],
  );
  if (!rows[0]) throw new Error("That software entry was not found.");
}

export async function removeSoftwareItem(sql: Sql, actor: SoftwareActor, shopId: string, itemId: number): Promise<void> {
  assertCanManageSoftware(actor);
  const files = await sql.query<{ volume_id: number | null; volume_key: string | null }>(
    `select volume_id, volume_key from software_file where item_id = $1 and shop_id = $2`,
    [itemId, shopId],
  );
  const gone = await sql.query<{ id: number }>(
    `delete from software_item where id = $1 and shop_id = $2 returning id`,
    [itemId, shopId],
  );
  if (!gone[0]) throw new Error("That software entry was not found.");
  await forgetVolumeCopies(sql, shopId, files);
}

export async function removeSoftwareFile(sql: Sql, actor: SoftwareActor, shopId: string, fileId: number): Promise<void> {
  assertCanManageSoftware(actor);
  const rows = await sql.query<{ volume_id: number | null; volume_key: string | null }>(
    `delete from software_file where id = $1 and shop_id = $2 returning volume_id, volume_key`,
    [fileId, shopId],
  );
  if (!rows[0]) throw new Error("That file was not found.");
  await forgetVolumeCopies(sql, shopId, rows);
}

async function forgetVolumeCopies(
  sql: Sql,
  shopId: string,
  files: { volume_id: number | null; volume_key: string | null }[],
): Promise<void> {
  let target: Awaited<ReturnType<typeof volumeDropTarget>> | null = null;
  try {
    target = await volumeDropTarget(sql, "software", shopId);
  } catch {
    target = null;
  }
  if (!target) return;
  for (const file of files) {
    if (!file.volume_key || Number(file.volume_id) !== target.volumeId) continue;
    await discardSoftwareObject(target, file.volume_key);
  }
}

export async function beginSoftwareUpload(
  sql: Sql,
  actor: SoftwareActor,
  shopId: string,
  userId: string,
  opts: { itemId: number; filename: string; totalBytes: number },
): Promise<{ uploadId: string }> {
  assertCanManageSoftware(actor);
  assertSoftwareSize(opts.totalBytes);
  const filename = cleanSoftwareFilename(opts.filename);
  const item = await sql.query<{ id: number }>(
    `select id from software_item where id = $1 and shop_id = $2`,
    [opts.itemId, shopId],
  );
  if (!item[0]) throw new Error("That software entry was not found.");
  await sql.query(`delete from software_upload where created_at < now() - interval '1 day'`);
  const target = await volumeDropTarget(sql, "software", shopId);
  const uploadId = newObjectId("soft");
  await sql.query(
    `insert into software_upload (
       id, shop_id, user_id, item_id, filename, total_bytes, next_offset, volume_id, volume_key
     ) values ($1, $2, $3, $4, $5, $6, 0, $7, $8)`,
    [uploadId, shopId, userId, opts.itemId, filename, opts.totalBytes, target.volumeId, uploadId],
  );
  return { uploadId };
}

export async function receiveSoftwareChunk(
  sql: Sql,
  actor: SoftwareActor,
  shopId: string,
  userId: string,
  opts: { uploadId: string; offset: number; bytes: Buffer },
): Promise<{ done: boolean; received: number; sha256?: string; fileId?: number }> {
  assertCanManageSoftware(actor);
  const session = await sql.query<{
    item_id: number;
    filename: string;
    total_bytes: number | string;
    next_offset: number | string;
    volume_id: number;
    volume_key: string;
  }>(
    `select item_id, filename, total_bytes, next_offset, volume_id, volume_key
       from software_upload where id = $1 and shop_id = $2 and user_id = $3`,
    [opts.uploadId, shopId, userId],
  );
  const row = session[0];
  if (!row) throw new Error("Upload not found.");
  const total = num(row.total_bytes);
  const next = num(row.next_offset);
  assertSoftwareSize(total);
  if (opts.offset !== next) throw new Error("Upload pieces arrived out of order.");
  if (!opts.bytes.length || opts.bytes.length > UPLOAD_CHUNK_BYTES + 64) throw new Error("Chunk is the wrong size.");
  if (opts.offset + opts.bytes.length > total) throw new Error("Chunk is past the end of the file.");
  const target = await volumeDropTarget(sql, "software", shopId);
  if (target.volumeId !== Number(row.volume_id)) throw new Error("The software volume changed. Start the upload again.");
  await putDropSlice(target, row.volume_key, opts.bytes, opts.offset);
  const received = opts.offset + opts.bytes.length;
  await sql.query(`update software_upload set next_offset = $2 where id = $1`, [opts.uploadId, received]);
  if (received < total) return { done: false, received };
  try {
    const bytes = await getModuleFile(sql, {
      moduleId: "software",
      volumeId: target.volumeId,
      shopId,
      callerShopId: shopId,
      id: row.volume_key,
    });
    if (bytes.length !== total) throw new Error("Upload is incomplete.");
    const saved = await acceptSoftwareBytes(sql, {
      actor,
      shopId,
      userId,
      itemId: Number(row.item_id),
      filename: row.filename,
      bytes,
      staged: { volumeId: target.volumeId, volumeKey: row.volume_key },
    });
    await sql.query(`delete from software_upload where id = $1`, [opts.uploadId]);
    return { done: true, received, sha256: saved.sha256, fileId: saved.fileId };
  } catch (err) {
    await discardSoftwareObject(target, row.volume_key);
    await sql.query(`delete from software_upload where id = $1`, [opts.uploadId]);
    throw err;
  }
}

export async function openSoftwareDownload(
  sql: Sql,
  actor: SoftwareActor,
  shopId: string,
  userId: string,
  fileId: number,
): Promise<{ filename: string; bytes: Buffer; sha256: string }> {
  const rows = await sql.query<{
    filename: string;
    sha256: string;
    volume_id: number | null;
    volume_key: string | null;
    item_id: number;
    item_name: string;
    license_kind: string;
  }>(
    `select f.filename, f.sha256, f.volume_id, f.volume_key, f.item_id, i.name as item_name, i.license_kind
       from software_file f
       join software_item i on i.id = f.item_id and i.shop_id = f.shop_id
      where f.id = $1 and f.shop_id = $2`,
    [fileId, shopId],
  );
  const file = rows[0];
  if (!file || file.volume_id == null || !file.volume_key) throw new Error("Not found");
  const roleRows = await sql.query<{ role_slug: string }>(
    `select role_slug from software_item_role where item_id = $1`,
    [file.item_id],
  );
  const roles = roleRows.map((row) => row.role_slug);
  if (!canSeeSoftwareItem(actor, { licenseKind: file.license_kind, roles })) throw new Error("Not found");
  const bytes = await getModuleFile(sql, {
    moduleId: "software",
    volumeId: Number(file.volume_id),
    shopId,
    callerShopId: shopId,
    id: file.volume_key,
  });
  if (sha256Hex(bytes) !== file.sha256) throw new Error("That file on the volume does not match its checksum.");
  await sql.query(
    `insert into software_download (shop_id, item_id, file_id, item_name, filename, user_id)
     values ($1, $2, $3, $4, $5, $6)`,
    [shopId, file.item_id, fileId, file.item_name, file.filename, userId],
  );
  return { filename: file.filename, bytes, sha256: file.sha256 };
}

export async function listSoftwareDownloads(sql: Sql, actor: SoftwareActor, shopId: string): Promise<SoftwareLogView[]> {
  if (!canSeeSoftwareLog(actor)) throw new Error("Only the owner can see the download log.");
  const rows = await sql.query<{ id: number; item_name: string; filename: string; user_id: string; downloaded_at: string | Date }>(
    `select id, item_name, filename, user_id, downloaded_at
       from software_download where shop_id = $1
      order by downloaded_at desc, id desc limit 50`,
    [shopId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    itemName: row.item_name,
    filename: row.filename,
    userId: row.user_id,
    downloadedAt: iso(row.downloaded_at),
  }));
}
