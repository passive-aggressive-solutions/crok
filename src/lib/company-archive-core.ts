/**
 * Export, restore, and reset one company.
 *
 * The caller is the signed-in user. The shop id comes from that user's employee
 * row. A client cannot name another company. Admin and IT Admin are refused
 * before any other table is read.
 *
 * Knox drops (`knox_drops`) and the older encrypted shop drops are left out.
 * They are sealed in the browser and expire on their own. ai_access is included
 * in the archive and left in place: that log is append-only. The table list is
 * company-archive-registry.ts. Rows are still chosen the same way: shop_id,
 * then user_id, then a foreign key to a table that already has that scope.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { passwordMismatch } from "./auth/password-match.ts";
import { attachmentDir } from "./attach-dir.ts";
import { BUILD_INFO } from "./build-info.generated.ts";
import { FileScanError, requireCleanStream } from "./file-scan.ts";
import { totpOk } from "./totp.ts";
import {
  CompanyDataError,
  EXPORT_DID_NOT_FINISH,
  EXPORT_FAILED_RESET,
  INCOMPATIBLE,
  MFA_BAD,
  MFA_LOCK,
  MFA_MISSING,
  NAME_BLANK,
  NAME_MISMATCH,
  NEWER_MIGRATION,
  OPEN_FAILED,
  OTHER_COMPANY,
  OWNER_ONLY,
  TAMPERED,
  canonical,
  companyNameMatches,
  companyOwnerDecision,
  fileName,
  frameBytes,
  frameFileEnd,
  frameFileHeader,
  frameManifest,
  frameRows,
  migrationCompatible,
  packArchive,
  sha256Hex,
  unpackArchive,
  type CompanyManifest,
  type FileHeader,
} from "./company-archive-format.ts";
import {
  ARCHIVE_EXCLUDED_NAMES,
  ARCHIVE_EXPORT_ONLY_NAMES,
  ARCHIVE_OWNED_NAMES,
} from "./company-archive-registry.ts";

export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
type Env = Record<string, string | undefined>;

const IDENT = /^[a-z_][a-z0-9_]*$/;
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;
const BATCH = 80;

/** Tables the archive does not copy. */
const EXCLUDED = ARCHIVE_EXCLUDED_NAMES;

/** Read into the archive. Never deleted or rewritten. */
const APPEND_ONLY = ARCHIVE_EXPORT_ONLY_NAMES;

/** Company tables. A table that is not here and not excluded is not copied. */
const OWNED = ARCHIVE_OWNED_NAMES;

type Col = {
  name: string;
  udt: string;
  nullable: boolean;
  hasDefault: boolean;
};

type Fk = { child: string; parent: string; childCol: string; parentCol: string };

type Table = {
  name: string;
  columns: Col[];
  pk: string[];
  pred: string;
  shop: boolean;
  user: boolean;
};

type Model = { tables: Map<string, Table>; fks: Fk[]; order: string[] };

export type Actor = { userId: string; shopId: string; role: string };

export type ExportOk = {
  ok: true;
  id: string;
  bytes: number;
  files: number;
  tables: number;
  createdAt: string;
  shopId: string;
  companyName: string;
};

export type StepNo = { ok: false; status: number; message: string; exportId?: string };

export type FilePorts = {
  readDisk: (key: string) => Promise<Buffer | null>;
  writeDisk: (key: string, bytes: Buffer) => Promise<void>;
  removeDisk: (key: string) => Promise<void>;
  readVolume: (volumeId: number, key: string) => Promise<Buffer | null>;
  writeVolume: (volumeId: number, key: string, bytes: Buffer) => Promise<void>;
  removeVolume: (volumeId: number, key: string) => Promise<void>;
};

export function companyExportDir(env: Env = {}, cwd = process.cwd()): string {
  const explicit = env.CROK_COMPANY_EXPORT_DIR?.trim();
  if (explicit) return explicit;
  const data = env.CROK_DATA_DIR?.trim();
  if (data) return path.join(data, "company-exports");
  return path.join(cwd, "data", "company-exports");
}

function ident(name: string): string {
  if (!IDENT.test(name)) throw new CompanyDataError(INCOMPATIBLE);
  return `"${name}"`;
}

function shopFolder(root: string, shopId: string): string {
  const name = createHash("sha256").update(`crok-company:${shopId}`).digest("hex").slice(0, 24);
  const dir = path.resolve(root, name);
  const base = path.resolve(root);
  if (dir !== base && !dir.startsWith(base + path.sep)) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
  return dir;
}

export function exportPath(root: string, shopId: string, id: string): string | null {
  if (!/^[a-f0-9]{32}$/.test(id)) return null;
  const file = path.resolve(shopFolder(root, shopId), `${id}.crokco`);
  const dir = shopFolder(root, shopId);
  if (file !== dir && !file.startsWith(dir + path.sep)) return null;
  return file;
}

export async function requireCompanyOwner(q: Q, userId: string): Promise<(Actor & { ok: true }) | StepNo> {
  const rows = await q<{ shop_id: string; role: string; active: boolean }>(
    `select shop_id, role, active from employees where user_id = $1 order by id`,
    [userId],
  );
  const owner = rows.find((row) => companyOwnerDecision(row.role).ok && row.active !== false) ?? rows.find((row) => companyOwnerDecision(row.role).ok);
  const chosen = owner ?? rows[0];
  const decision = companyOwnerDecision(chosen?.role);
  if (!chosen || !decision.ok) return { ok: false, status: 403, message: OWNER_ONLY };
  const shopId = String(chosen.shop_id || "").trim();
  if (!shopId) return { ok: false, status: 403, message: OWNER_ONLY };
  return { ok: true, userId, shopId, role: "owner" };
}

export async function companyDisplayName(q: Q, shopId: string): Promise<string> {
  const present = await q<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_name in ('company', 'recruit_careers_site')`,
  );
  const names = new Set(present.map((row) => row.table_name));
  if (names.has("company")) {
    const rows = await q<{ name: string; shop_id: string }>(`select name, shop_id from company where id = 1`);
    const row = rows[0];
    const shop = String(row?.shop_id || "").trim();
    const name = String(row?.name || "").trim();
    if (name && (!shop || shop === shopId)) return name;
  }
  if (names.has("recruit_careers_site")) {
    const rows = await q<{ company_name: string }>(
      `select company_name from recruit_careers_site where shop_id = $1`,
      [shopId],
    );
    const name = String(rows[0]?.company_name || "").trim();
    if (name) return name;
  }
  return shopId;
}

async function loadModel(q: Q): Promise<Model> {
  const tables = new Map<string, Table>();
  const cols = await q<{
    table_name: string;
    column_name: string;
    udt_name: string;
    is_nullable: string;
    column_default: string | null;
  }>(
    `select c.table_name, c.column_name, c.udt_name, c.is_nullable, c.column_default
       from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
      order by c.table_name, c.ordinal_position`,
  );
  for (const row of cols) {
    if (!IDENT.test(row.table_name) || !IDENT.test(row.column_name)) continue;
    if (row.table_name.startsWith("_") || EXCLUDED.has(row.table_name) || !OWNED.has(row.table_name)) continue;
    let table = tables.get(row.table_name);
    if (!table) {
      table = { name: row.table_name, columns: [], pk: [], pred: "", shop: false, user: false };
      tables.set(row.table_name, table);
    }
    table.columns.push({
      name: row.column_name,
      udt: row.udt_name,
      nullable: row.is_nullable === "YES",
      hasDefault: row.column_default != null,
    });
    if (row.column_name === "shop_id") table.shop = true;
    if (row.column_name === "user_id") table.user = true;
  }
  const pks = await q<{ table_name: string; column_name: string }>(
    `select kcu.table_name, kcu.column_name
       from information_schema.table_constraints tc
       join information_schema.key_column_usage kcu
         on tc.constraint_name = kcu.constraint_name
        and tc.table_schema = kcu.table_schema
        and tc.table_name = kcu.table_name
      where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'
      order by kcu.table_name, kcu.ordinal_position`,
  );
  for (const row of pks) {
    const table = tables.get(row.table_name);
    if (table && IDENT.test(row.column_name)) table.pk.push(row.column_name);
  }
  const fkRows = await q<{
    constraint_name: string;
    child_table: string;
    child_col: string;
    parent_table: string;
    parent_col: string;
  }>(
    `select tc.constraint_name,
            tc.table_name as child_table,
            kcu.column_name as child_col,
            ccu.table_name as parent_table,
            ccu.column_name as parent_col
       from information_schema.table_constraints tc
       join information_schema.key_column_usage kcu
         on tc.constraint_name = kcu.constraint_name
        and tc.table_schema = kcu.table_schema
        and tc.table_name = kcu.table_name
       join information_schema.constraint_column_usage ccu
         on ccu.constraint_name = tc.constraint_name
        and ccu.table_schema = tc.table_schema
      where tc.table_schema = 'public' and tc.constraint_type = 'FOREIGN KEY'`,
  );
  const grouped = new Map<string, Fk[]>();
  for (const row of fkRows) {
    const list = grouped.get(row.constraint_name) ?? [];
    list.push({
      child: row.child_table,
      parent: row.parent_table,
      childCol: row.child_col,
      parentCol: row.parent_col,
    });
    grouped.set(row.constraint_name, list);
  }
  const fks: Fk[] = [];
  for (const list of grouped.values()) {
    if (list.length !== 1) continue;
    const fk = list[0]!;
    if (!IDENT.test(fk.child) || !IDENT.test(fk.parent) || !IDENT.test(fk.childCol) || !IDENT.test(fk.parentCol)) continue;
    if (fk.child === fk.parent) continue;
    fks.push(fk);
  }
  const exclusive = `${ident("user_id")} in (
    select e.user_id from employees e
    where e.shop_id = $1 and e.user_id is not null
      and not exists (
        select 1 from employees o where o.user_id = e.user_id and o.shop_id <> $1
      )
  )`;
  for (const table of tables.values()) {
    if (!table.shop) continue;
    const shop = `${ident("shop_id")} = $1`;
    if (table.user) {
      table.pred = `(${shop} or (${ident("shop_id")} is null and (${ident("user_id")} = $1 or ${exclusive})))`;
    } else {
      table.pred = shop;
    }
  }
  let guard = 0;
  let grew = true;
  while (grew && guard++ < tables.size + 2) {
    grew = false;
    for (const table of tables.values()) {
      if (table.shop) continue;
      const links = fks.filter((fk) => fk.child === table.name && tables.has(fk.parent));
      if (links.some((fk) => !tables.get(fk.parent)?.pred)) continue;
      const ors: string[] = [];
      if (table.user) {
        ors.push(`${ident("user_id")} = $1`);
        if (tables.has("employees")) ors.push(exclusive);
      }
      for (const fk of links) {
        const parent = tables.get(fk.parent)!;
        ors.push(
          `${ident(fk.childCol)} in (select ${ident(fk.parentCol)} from ${ident(parent.name)} where ${parent.pred})`,
        );
      }
      if (!ors.length) continue;
      const ands = links.map((fk) => {
        const parent = tables.get(fk.parent)!;
        return `(${ident(fk.childCol)} is null or ${ident(fk.childCol)} in (select ${ident(fk.parentCol)} from ${ident(parent.name)} where ${parent.pred}))`;
      });
      const orSql = ors.length === 1 ? ors[0]! : `(${ors.join(" or ")})`;
      const sql = ands.length ? `(${orSql} and ${ands.join(" and ")})` : orSql;
      if (table.pred !== sql) {
        table.pred = sql;
        grew = true;
      }
    }
  }
  for (const [name, table] of tables) {
    if (!table.pred) tables.delete(name);
  }
  const names = [...tables.keys()];
  const waiting = new Map<string, Set<string>>();
  for (const name of names) waiting.set(name, new Set());
  for (const fk of fks) {
    if (!tables.has(fk.child) || !tables.has(fk.parent)) continue;
    waiting.get(fk.parent)?.add(fk.child);
  }
  const order: string[] = [];
  const left = new Set(names);
  let ready = names.filter((name) => waiting.get(name)?.size === 0);
  while (ready.length) {
    const name = ready.pop()!;
    if (!left.delete(name)) continue;
    order.push(name);
    for (const [parent, deps] of waiting) {
      if (!deps.delete(name)) continue;
      if (deps.size === 0 && left.has(parent)) ready.push(parent);
    }
  }
  for (const name of left) order.push(name);
  return { tables, fks, order };
}

async function withShop<T>(q: Q, actor: Actor, fn: () => Promise<T>): Promise<T> {
  await q("begin");
  try {
    // crok.mail_scope = 'shop': the step-up company export, reset, and restore carry every
    // person's sealed mailbox link (0279). The links stay sealed; the key is not in the archive.
    await q(
      `select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true), set_config('crok.mail_scope', 'shop', true)`,
      [actor.shopId, actor.userId],
    );
    const out = await fn();
    await q("commit");
    return out;
  } catch (err) {
    try {
      await q("rollback");
    } catch {
      /* the failed statement already closed the transaction */
    }
    throw err;
  }
}

function asBuffer(value: unknown): Buffer | null {
  if (value == null) return null;
  if (Buffer.isBuffer(value)) return value.length ? value : null;
  if (value instanceof Uint8Array) {
    const buf = Buffer.from(value);
    return buf.length ? buf : null;
  }
  return null;
}

function plainCell(value: unknown, udt: string): unknown {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if ((udt === "json" || udt === "jsonb") && typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

async function* tableFrames(
  q: Q,
  table: Table,
  shopId: string,
  ports: FilePorts,
  files: { id: string; sha256: string; bytes: number }[],
  checksums: Map<string, { rows: number; sha256: string }>,
): AsyncGenerator<Buffer> {
  const hash = createHash("sha256");
  let count = 0;
  const bytea = table.columns.filter((col) => col.udt === "bytea");
  const shown = table.columns.filter((col) => col.udt !== "bytea");
  const selectList = (shown.length ? shown : table.columns).map((col) => ident(col.name)).join(", ");
  const order = table.pk.length ? ` order by ${table.pk.map(ident).join(", ")}` : "";
  for (let offset = 0; ; offset += BATCH) {
    const rows = await q<Record<string, unknown>>(
      `select ${selectList} from ${ident(table.name)} where ${table.pred}${order} limit ${BATCH} offset $2`,
      [shopId, offset],
    );
    if (!rows.length) break;
    const out: Record<string, unknown>[] = [];
    for (const row of rows) {
      const pk = pkText(table, row);
      const plain: Record<string, unknown> = {};
      for (const col of shown.length ? shown : table.columns) {
        if (col.udt === "bytea") continue;
        plain[col.name] = plainCell(row[col.name], col.udt);
      }
      for (const col of bytea) {
        const loaded = await q<Record<string, unknown>>(
          `select ${ident(col.name)} as bytes from ${ident(table.name)} where ${table.pred} and ${pkMatch(table)}`,
          pkParams(shopId, table, row),
        );
        const bytes = asBuffer(loaded[0]?.bytes);
        if (!bytes) {
          plain[col.name] = null;
          continue;
        }
        const id = fileId(table.name, pk, col.name);
        const fileFrames = await emitFile(id, bytes, {
          id,
          sha256: sha256Hex(bytes),
          bytes: bytes.length,
          filename: fileLabel(row, col.name),
          table: table.name,
          column: col.name,
        });
        for (const frame of fileFrames) yield frame;
        files.push({ id, sha256: sha256Hex(bytes), bytes: bytes.length });
        plain[col.name] = { $crokFile: id };
      }
      if (!bytea.some((col) => plain[col.name] && typeof plain[col.name] === "object")) {
        const external = await externalFile(q, table, row, shopId, ports);
        if (external) {
        const id = fileId(table.name, pk, external.column);
        const header: FileHeader = {
          id,
          sha256: sha256Hex(external.bytes),
          bytes: external.bytes.length,
          filename: external.filename,
          table: table.name,
          column: external.column,
          storageKey: external.storageKey,
          volumeId: external.volumeId,
          volumeKey: external.volumeKey,
        };
        for (const frame of await emitFile(id, external.bytes, header)) yield frame;
        files.push({ id, sha256: header.sha256, bytes: header.bytes });
      }
      }
      const line = canonical(plain);
      hash.update(line);
      hash.update("\n");
      count += 1;
      out.push(plain);
    }
    yield frameRows(table.name, out);
    if (rows.length < BATCH) break;
  }
  if (count === 0) yield frameRows(table.name, []);
  checksums.set(table.name, { rows: count, sha256: count === 0 ? sha256Hex(Buffer.alloc(0)) : hash.digest("hex") });
}

function pkText(table: Table, row: Record<string, unknown>): string {
  const keys = table.pk.length ? table.pk : table.columns.map((col) => col.name);
  return keys.map((key) => String(row[key] ?? "")).join("_").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80) || "row";
}

function fileId(table: string, pk: string, column: string): string {
  const raw = `${table}.${pk}.${column}`.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 160);
  return raw || "file";
}

function fileLabel(row: Record<string, unknown>, column: string): string {
  const name = row.filename ?? row.name ?? column;
  return String(name || "file").replace(/[\r\n"]/g, "").slice(0, 180) || "file";
}

function pkMatch(table: Table): string {
  if (table.pk.length === 0) return "true";
  return table.pk.map((col, i) => `${ident(col)} = $${i + 2}`).join(" and ");
}

function pkParams(shopId: string, table: Table, row: Record<string, unknown>): unknown[] {
  return [shopId, ...table.pk.map((col) => row[col])];
}

async function emitFile(id: string, bytes: Buffer, header: FileHeader): Promise<Buffer[]> {
  const out = [frameFileHeader(header)];
  const size = 1024 * 1024;
  if (!bytes.length) out.push(frameBytes(Buffer.alloc(0)));
  for (let i = 0; i < bytes.length; i += size) out.push(frameBytes(bytes.subarray(i, i + size)));
  out.push(frameFileEnd());
  return out;
}

async function externalFile(
  q: Q,
  table: Table,
  row: Record<string, unknown>,
  shopId: string,
  ports: FilePorts,
): Promise<{ column: string; bytes: Buffer; filename: string; storageKey?: string; volumeId?: number; volumeKey?: string } | null> {
  const volumeKey = stringCol(table, row, "volume_key");
  const storageKey = stringCol(table, row, "storage_key");
  if (!volumeKey && !storageKey) return null;
  if (volumeKey && table.columns.some((col) => col.name === "volume_id")) {
    const id = Number(row.volume_id);
    if (Number.isInteger(id) && id > 0) {
      const bytes = await ports.readVolume(id, volumeKey);
      if (!bytes) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
      return { column: "volume_key", bytes, filename: fileLabel(row, "volume_key"), volumeId: id, volumeKey };
    }
  }
  if (storageKey) {
    const bytes = await ports.readDisk(storageKey);
    if (!bytes) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
    return { column: "storage_key", bytes, filename: fileLabel(row, "storage_key"), storageKey };
  }
  void q;
  void shopId;
  return null;
}

function stringCol(table: Table, row: Record<string, unknown>, name: string): string {
  if (!table.columns.some((col) => col.name === name)) return "";
  return String(row[name] ?? "").trim();
}

async function* exportFrames(
  q: Q,
  model: Model,
  actor: Actor,
  ports: FilePorts,
  companyName: string,
  summary: { files: number; tables: number; createdAt: string },
): AsyncGenerator<Buffer> {
  const checksums = new Map<string, { rows: number; sha256: string }>();
  const files: { id: string; sha256: string; bytes: number }[] = [];
  const names = [...model.tables.keys()].sort();
  for (const name of names) {
    const table = model.tables.get(name)!;
    yield* tableFrames(q, table, actor.shopId, ports, files, checksums);
  }
  const tables: CompanyManifest["tables"] = {};
  for (const name of names) {
    tables[name] = checksums.get(name) ?? { rows: 0, sha256: sha256Hex(Buffer.alloc(0)) };
  }
  const manifest: CompanyManifest = {
    v: 1,
    shopId: actor.shopId,
    companyName,
    createdAt: new Date().toISOString(),
    migration: await currentMigration(q),
    crokVersion: BUILD_INFO.version.trim() || "dev",
    tables,
    files,
  };
  summary.files = files.length;
  summary.tables = names.length;
  summary.createdAt = manifest.createdAt;
  yield frameManifest(manifest);
}

async function currentMigration(q: Q): Promise<string> {
  const found = await q<{ table_name: string }>(
    `select table_name from information_schema.tables where table_schema = 'public' and table_name = '_migrations'`,
  );
  if (!found.length) return "0000_none.sql";
  const rows = await q<{ name: string }>(`select name from _migrations order by name desc limit 1`);
  return rows[0]?.name || "0000_none.sql";
}

export async function exportCompanyFor(
  q: Q,
  opts: { userId: string; password: string; confirmPassword: string; env?: Env; cwd?: string; ports?: FilePorts },
): Promise<ExportOk | StepNo> {
  const mismatch = passwordMismatch(opts.password, opts.confirmPassword);
  if (mismatch) return { ok: false, status: 400, message: mismatch };
  const actor = await requireCompanyOwner(q, opts.userId);
  if (!actor.ok) return actor;
  if (opts.password.length < 12 || opts.password.length > 256) {
    return { ok: false, status: 400, message: EXPORT_DID_NOT_FINISH };
  }
  const env = opts.env ?? {};
  const root = companyExportDir(env, opts.cwd);
  const ports = opts.ports ?? (await defaultPorts(q, env, opts.cwd));
  const companyName = await companyDisplayName(q, actor.shopId);
  const id = randomBytes(16).toString("hex");
  const dir = shopFolder(root, actor.shopId);
  const dest = exportPath(root, actor.shopId, id);
  if (!dest) return { ok: false, status: 400, message: EXPORT_DID_NOT_FINISH };
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const summary = { files: 0, tables: 0, createdAt: "" };
    await withShop(q, actor, async () => {
      const model = await loadModel(q);
      await packArchive(dest, opts.password, exportFrames(q, model, actor, ports, companyName, summary));
      const info = await stat(dest);
      if (!info.isFile() || info.size < 32) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
    });
    const info = await stat(dest);
    const sidecar = {
      id,
      bytes: info.size,
      files: summary.files,
      tables: summary.tables,
      createdAt: summary.createdAt,
    };
    await writeFile(path.join(dir, `${id}.json`), JSON.stringify(sidecar), { mode: 0o600 });
    return {
      ok: true,
      id,
      bytes: info.size,
      files: summary.files,
      tables: summary.tables,
      createdAt: summary.createdAt,
      shopId: actor.shopId,
      companyName,
    };
  } catch (err) {
    await rm(dest, { force: true }).catch(() => undefined);
    await rm(`${dest}.partial`, { force: true }).catch(() => undefined);
    if (err instanceof CompanyDataError) return { ok: false, status: err.status, message: err.message };
    throw err;
  }
}

export async function listCompanyExports(q: Q, userId: string, env: Env = {}, cwd = process.cwd()): Promise<
  | { ok: true; companyName: string; exports: { id: string; bytes: number; files: number; tables: number; createdAt: string }[] }
  | StepNo
> {
  const actor = await requireCompanyOwner(q, userId);
  if (!actor.ok) return actor;
  const companyName = await companyDisplayName(q, actor.shopId);
  const dir = shopFolder(companyExportDir(env, cwd), actor.shopId);
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    names = [];
  }
  const exports: { id: string; bytes: number; files: number; tables: number; createdAt: string }[] = [];
  for (const name of names) {
    if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, name), "utf8")) as {
        id: string;
        bytes: number;
        files: number;
        tables: number;
        createdAt: string;
      };
      if (!exportPath(companyExportDir(env, cwd), actor.shopId, parsed.id)) continue;
      exports.push(parsed);
    } catch {
      /* skip a broken sidecar */
    }
  }
  exports.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return { ok: true, companyName, exports };
}

async function confirmCode(q: Q, userId: string, code: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const rows = await q<{ secret: string; enabled: boolean; fails: number; locked_until: string | null }>(
    `select secret, enabled, fails, locked_until from shop_mfa where user_id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row?.enabled || !row.secret) return { ok: false, message: MFA_MISSING };
  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) return { ok: false, message: MFA_LOCK };
  if (!(await totpOk(row.secret, code))) {
    const fails = Number(row.fails || 0) + 1;
    const lock = fails >= LOCK_AFTER ? new Date(Date.now() + LOCK_MS).toISOString() : null;
    await q(`update shop_mfa set fails = $2, locked_until = $3 where user_id = $1`, [userId, fails, lock]);
    return { ok: false, message: lock ? MFA_LOCK : MFA_BAD };
  }
  await q(`update shop_mfa set fails = 0, locked_until = null where user_id = $1`, [userId]);
  return { ok: true };
}

export async function resetCompanyFor(
  q: Q,
  opts: {
    userId: string;
    password: string;
    confirmPassword: string;
    companyName: string;
    code: string;
    /** Set only after requireMajorStepUp has already accepted the default method. */
    stepUpChecked?: boolean;
    env?: Env;
    cwd?: string;
    ports?: FilePorts;
  },
): Promise<({ ok: true; id: string; createdAt: string; companyName: string }) | StepNo> {
  const mismatch = passwordMismatch(opts.password, opts.confirmPassword);
  if (mismatch) return { ok: false, status: 400, message: mismatch };
  const actor = await requireCompanyOwner(q, opts.userId);
  if (!actor.ok) return actor;
  let exported: ExportOk | StepNo;
  try {
    exported = await exportCompanyFor(q, opts);
  } catch {
    return { ok: false, status: 400, message: EXPORT_FAILED_RESET };
  }
  if (!exported.ok) {
    return {
      ok: false,
      status: exported.status === 403 ? 403 : 400,
      message: exported.status === 403 ? OWNER_ONLY : EXPORT_FAILED_RESET,
    };
  }
  const expected = await companyDisplayName(q, actor.shopId);
  if (!expected.trim()) return { ok: false, status: 400, message: NAME_BLANK, exportId: exported.id };
  if (!companyNameMatches(opts.companyName, expected)) {
    return { ok: false, status: 400, message: NAME_MISMATCH, exportId: exported.id };
  }
  if (!opts.stepUpChecked) {
    const code = await confirmCode(q, opts.userId, opts.code);
    if (!code.ok) return { ok: false, status: 400, message: code.message, exportId: exported.id };
  }
  try {
    const env = opts.env ?? {};
    const ports = opts.ports ?? (await defaultPorts(q, env, opts.cwd));
    await wipeCompany(q, actor, { keepOwners: true, ports });
  } catch {
    return { ok: false, status: 400, message: "The company was not reset.", exportId: exported.id };
  }
  return { ok: true, id: exported.id, createdAt: exported.createdAt, companyName: expected };
}

export async function restoreCompanyFor(
  q: Q,
  opts: { userId: string; password: string; archivePath: string; env?: Env; cwd?: string; ports?: FilePorts },
): Promise<{ ok: true; files: number; tables: number; companyName: string } | StepNo> {
  const actor = await requireCompanyOwner(q, opts.userId);
  if (!actor.ok) return actor;
  const dest = path.join(path.dirname(opts.archivePath), `.check-${randomBytes(8).toString("hex")}`);
  try {
    const info = await stat(opts.archivePath);
    await requireCleanStream(createReadStream(opts.archivePath), info.size, "company-export.crokco");
    const manifest = await unpackArchive(opts.archivePath, opts.password, dest);
    if (manifest.shopId !== actor.shopId) return { ok: false, status: 400, message: OTHER_COMPANY };
    const current = await currentMigration(q);
    if (!migrationCompatible(manifest.migration, current)) return { ok: false, status: 400, message: NEWER_MIGRATION };
    const model = await loadModel(q);
    await assertFits(model, actor.shopId, dest, manifest);
    await scanRestoredFiles(dest, manifest);
    const env = opts.env ?? {};
    const ports = opts.ports ?? (await defaultPorts(q, env, opts.cwd));
    await applyRestore(q, actor, model, dest, manifest);
    await putExternal(dest, manifest, ports);
    return { ok: true, files: manifest.files.length, tables: Object.keys(manifest.tables).length, companyName: manifest.companyName };
  } catch (err) {
    if (err instanceof FileScanError) {
      return { ok: false, status: 400, message: `${err.message} Nothing was restored.` };
    }
    if (err instanceof CompanyDataError) return { ok: false, status: err.status, message: err.message };
    return { ok: false, status: 400, message: TAMPERED };
  } finally {
    await rm(dest, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function acceptCompanyArchive(
  q: Q,
  opts: { userId: string; password: string; archivePath: string; env?: Env; cwd?: string; ports?: FilePorts },
): Promise<{ ok: true; files: number; tables: number; companyName: string } | StepNo> {
  const actor = await requireCompanyOwner(q, opts.userId);
  if (!actor.ok) return actor;
  const info = await stat(opts.archivePath);
  await requireCleanStream(createReadStream(opts.archivePath), info.size, "company-export.crokco");
  return restoreCompanyFor(q, opts);
}

async function scanRestoredFiles(dest: string, manifest: CompanyManifest): Promise<void> {
  for (const file of manifest.files) {
    const full = path.join(dest, "files", fileName(file.id));
    const meta = JSON.parse(await readFile(path.join(dest, "files", `${fileName(file.id)}.meta.json`), "utf8")) as FileHeader;
    await requireCleanStream(createReadStream(full), file.bytes, meta.filename || "upload");
  }
}

async function assertFits(model: Model, shopId: string, dest: string, manifest: CompanyManifest): Promise<void> {
  for (const tableName of Object.keys(manifest.tables)) {
    if (!model.tables.has(tableName) && !APPEND_ONLY.has(tableName)) {
      if (!model.tables.has(tableName)) throw new CompanyDataError(INCOMPATIBLE);
    }
  }
  const ids = new Map<string, Set<string>>();
  for (const table of model.tables.values()) {
    if (!manifest.tables[table.name]) throw new CompanyDataError(INCOMPATIBLE);
    const seen = new Set<string>();
    for await (const row of readRows(dest, table.name)) {
      for (const key of Object.keys(row)) {
        if (!table.columns.some((col) => col.name === key)) throw new CompanyDataError(INCOMPATIBLE);
      }
      for (const col of table.columns) {
        if (col.nullable || col.hasDefault) continue;
        if (!(col.name in row)) throw new CompanyDataError(INCOMPATIBLE);
      }
      if (table.shop && row.shop_id !== shopId) throw new CompanyDataError(OTHER_COMPANY);
      if (!table.shop && table.user && row.user_id != null && row.user_id !== shopId && !rowPointsHere(model, table, row, ids, shopId)) {
        /* A child row may carry the person's user id. Shop-bucket rows must use this shop. */
        if (!model.fks.some((fk) => fk.child === table.name)) throw new CompanyDataError(OTHER_COMPANY);
      }
      if (table.pk.length) seen.add(table.pk.map((col) => String(row[col] ?? "")).join("|"));
    }
    ids.set(table.name, seen);
  }
  for (const table of model.tables.values()) {
    for await (const row of readRows(dest, table.name)) {
      for (const fk of model.fks) {
        if (fk.child !== table.name || !model.tables.has(fk.parent)) continue;
        const value = row[fk.childCol];
        if (value == null || value === "") continue;
        const parentIds = ids.get(fk.parent);
        if (!parentIds || !parentIds.has(String(value))) throw new CompanyDataError(OTHER_COMPANY);
      }
    }
  }
}

function rowPointsHere(model: Model, table: Table, row: Record<string, unknown>, ids: Map<string, Set<string>>, shopId: string): boolean {
  if (row.user_id === shopId) return true;
  return model.fks.some((fk) => {
    if (fk.child !== table.name || !model.tables.has(fk.parent)) return false;
    const value = row[fk.childCol];
    if (value == null) return false;
    return ids.get(fk.parent)?.has(String(value)) === true;
  });
}

async function* readRows(dest: string, table: string): AsyncGenerator<Record<string, unknown>> {
  const file = path.join(dest, "tables", `${table}.ndjson`);
  try {
    await stat(file);
  } catch {
    return;
  }
  const lines = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    yield JSON.parse(line) as Record<string, unknown>;
  }
}

async function applyRestore(q: Q, actor: Actor, model: Model, dest: string, manifest: CompanyManifest): Promise<void> {
  await withShop(q, actor, async () => {
    await wipeCompany(q, actor, { keepOwners: false, ports: noopPorts(), model });
    for (const name of [...model.order].reverse()) {
      const table = model.tables.get(name);
      if (!table || APPEND_ONLY.has(name) || !manifest.tables[name]) continue;
      for await (const row of readRows(dest, name)) {
        await insertRow(q, table, row, dest);
      }
    }
    await bumpSequences(q, model);
  });
}

async function insertRow(q: Q, table: Table, row: Record<string, unknown>, dest: string): Promise<void> {
  const cols: string[] = [];
  const params: unknown[] = [];
  for (const col of table.columns) {
    if (!(col.name in row)) continue;
    cols.push(ident(col.name));
    params.push(await bindValue(col, row[col.name], dest));
  }
  if (!cols.length) return;
  const marks = params.map((_, i) => `$${i + 1}`).join(", ");
  await q(`insert into ${ident(table.name)} (${cols.join(", ")}) values (${marks})`, params);
}

async function bindValue(col: Col, value: unknown, dest: string): Promise<unknown> {
  if (value && typeof value === "object" && !Array.isArray(value) && "$crokFile" in (value as Record<string, unknown>)) {
    const id = String((value as { $crokFile?: string }).$crokFile || "");
    if (!id) return null;
    return readFile(path.join(dest, "files", fileName(id)));
  }
  if (value == null) return null;
  if (col.udt === "json" || col.udt === "jsonb") return JSON.stringify(value);
  return value;
}

async function wipeCompany(
  q: Q,
  actor: Actor,
  opts: { keepOwners: boolean; ports: FilePorts; model?: Model },
): Promise<void> {
  const run = async () => {
    const model = opts.model ?? (await loadModel(q));
    const keys = await collectFiles(q, model, actor.shopId);
    const pending = [...model.order];
    for (let pass = 0; pass < pending.length + 1 && pending.length; pass += 1) {
      const again: string[] = [];
      for (const name of pending) {
        if (APPEND_ONLY.has(name)) continue;
        const table = model.tables.get(name);
        if (!table) continue;
        const where =
          opts.keepOwners && name === "employees" && table.columns.some((col) => col.name === "role")
            ? `${table.pred} and coalesce(${ident("role")}, '') <> 'owner'`
            : table.pred;
        const wrote = await tryStep(q, `delete from ${ident(name)} where ${where}`, [actor.shopId]);
        if (!wrote) again.push(name);
      }
      if (again.length === pending.length) break;
      pending.length = 0;
      pending.push(...again);
    }
    if (pending.some((name) => !APPEND_ONLY.has(name))) {
      throw new CompanyDataError("The company data could not be cleared. Nothing was changed.");
    }
    await bumpSequences(q, model);
    for (const key of keys.disk) await opts.ports.removeDisk(key);
    for (const volume of keys.volumes) await opts.ports.removeVolume(volume.id, volume.key);
  };
  if (opts.model) await run();
  else await withShop(q, actor, run);
}

async function tryStep(q: Q, sql: string, params: unknown[]): Promise<boolean> {
  await q("savepoint crok_co");
  try {
    await q(sql, params);
    await q("release savepoint crok_co");
    return true;
  } catch (err) {
    try {
      await q("rollback to savepoint crok_co");
    } catch {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (/foreign key|constraint/i.test(message)) return false;
    throw err;
  }
}

async function collectFiles(q: Q, model: Model, shopId: string): Promise<{ disk: string[]; volumes: { id: number; key: string }[] }> {
  const disk: string[] = [];
  const volumes: { id: number; key: string }[] = [];
  for (const table of model.tables.values()) {
    if (APPEND_ONLY.has(table.name)) continue;
    if (table.columns.some((col) => col.name === "storage_key")) {
      const rows = await q<{ storage_key: string }>(
        `select storage_key from ${ident(table.name)} where ${table.pred} and storage_key is not null and storage_key <> ''`,
        [shopId],
      );
      for (const row of rows) disk.push(String(row.storage_key));
    }
    if (table.columns.some((col) => col.name === "volume_key") && table.columns.some((col) => col.name === "volume_id")) {
      const rows = await q<{ volume_id: number; volume_key: string }>(
        `select volume_id, volume_key from ${ident(table.name)} where ${table.pred} and volume_key is not null and volume_key <> ''`,
        [shopId],
      );
      for (const row of rows) {
        const id = Number(row.volume_id);
        if (Number.isInteger(id) && id > 0) volumes.push({ id, key: String(row.volume_key) });
      }
    }
  }
  return { disk, volumes };
}

async function bumpSequences(q: Q, model: Model): Promise<void> {
  for (const table of model.tables.values()) {
    if (table.pk.length !== 1) continue;
    const col = table.columns.find((item) => item.name === table.pk[0]);
    if (!col || !/^(int2|int4|int8)$/.test(col.udt)) continue;
    const seqRows = await q<{ seq: string | null }>(`select pg_get_serial_sequence($1, $2) as seq`, [table.name, col.name]);
    const seq = seqRows[0]?.seq;
    if (!seq || !/^[a-z0-9_.]+$/.test(seq)) continue;
    const maxRows = await q<{ n: number | string | null }>(
      `select max(${ident(col.name)}) as n from ${ident(table.name)}`,
    );
    const raw = maxRows[0]?.n;
    const empty = raw == null;
    const n = empty ? 1 : Number(raw);
    if (!Number.isFinite(n)) continue;
    await q(`select setval($1::regclass, $2, $3)`, [seq, n, !empty]);
  }
}

async function putExternal(dest: string, manifest: CompanyManifest, ports: FilePorts): Promise<void> {
  for (const file of manifest.files) {
    const meta = JSON.parse(await readFile(path.join(dest, "files", `${fileName(file.id)}.meta.json`), "utf8")) as FileHeader;
    const bytes = await readFile(path.join(dest, "files", fileName(file.id)));
    if (meta.storageKey) await ports.writeDisk(meta.storageKey, bytes);
    if (meta.volumeKey && meta.volumeId) await ports.writeVolume(meta.volumeId, meta.volumeKey, bytes);
  }
}

function noopPorts(): FilePorts {
  return {
    async readDisk() {
      return null;
    },
    async writeDisk() {},
    async removeDisk() {},
    async readVolume() {
      return null;
    },
    async writeVolume() {},
    async removeVolume() {},
  };
}

async function defaultPorts(q: Q, env: Env, cwd = process.cwd()): Promise<FilePorts> {
  const diskRoot = attachmentDir(env, cwd);
  return {
    readDisk: (key) => readUnder(diskRoot, key),
    writeDisk: (key, bytes) => writeUnder(diskRoot, key, bytes),
    removeDisk: (key) => removeUnder(diskRoot, key),
    async readVolume(volumeId, key) {
      const root = await volumeRoot(q, volumeId);
      if (!root) return null;
      return readUnder(root, key);
    },
    async writeVolume(volumeId, key, bytes) {
      const root = await volumeRoot(q, volumeId);
      if (!root) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
      await writeUnder(root, key, bytes);
    },
    async removeVolume(volumeId, key) {
      const root = await volumeRoot(q, volumeId);
      if (!root) return;
      await removeUnder(root, key);
    },
  };
}

async function volumeRoot(q: Q, volumeId: number): Promise<string | null> {
  const rows = await q<{ mount_path: string }>(`select mount_path from storage_volume where id = $1`, [volumeId]);
  const root = String(rows[0]?.mount_path || "").trim();
  return root || null;
}

async function readUnder(root: string, key: string): Promise<Buffer | null> {
  const full = await safeExisting(root, key);
  if (!full) return null;
  return readFile(full);
}

async function writeUnder(root: string, key: string, bytes: Buffer): Promise<void> {
  const full = safeJoin(root, key);
  if (!full) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, bytes, { mode: 0o600 });
}

async function removeUnder(root: string, key: string): Promise<void> {
  const full = await safeExisting(root, key);
  if (!full) return;
  await unlink(full);
}

function safeJoin(root: string, key: string): string | null {
  if (!root || !key || key.includes("\0") || path.isAbsolute(key)) return null;
  if (key.split(/[\\/]/).includes("..")) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, key);
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

async function safeExisting(root: string, key: string): Promise<string | null> {
  const full = safeJoin(root, key);
  if (!full) return null;
  const { realpath } = await import("node:fs/promises");
  let base: string;
  let real: string;
  try {
    base = await realpath(root);
    real = await realpath(full);
  } catch {
    return null;
  }
  if (real !== base && !real.startsWith(base + path.sep)) return null;
  return real;
}

/** Split the password prefix off an upload and store the archive. The password is not logged. */
export async function receiveCompanyUpload(body: ReadableStream<Uint8Array>, dest: string): Promise<string> {
  const { Readable } = await import("node:stream");
  const { open } = await import("node:fs/promises");
  const node = Readable.fromWeb(body as import("stream/web").ReadableStream);
  const fh = await open(dest, "w", 0o600);
  let buf = Buffer.alloc(0);
  let password = "";
  let wroteHeader = false;
  try {
    for await (const chunk of node) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      if (!wroteHeader) {
        buf = Buffer.concat([buf, bytes]);
        if (buf.length < 4) continue;
        const n = buf.readUInt32BE(0);
        if (n < 12 || n > 256) throw new CompanyDataError(OPEN_FAILED);
        if (buf.length < 4 + n) continue;
        password = buf.subarray(4, 4 + n).toString("utf8");
        const rest = buf.subarray(4 + n);
        buf = Buffer.alloc(0);
        if (rest.length) await fh.write(rest);
        wroteHeader = true;
        continue;
      }
      await fh.write(bytes);
    }
    if (!wroteHeader) throw new CompanyDataError(OPEN_FAILED);
    await fh.sync();
  } finally {
    await fh.close().catch(() => undefined);
  }
  return password;
}

export async function ownedExportFile(q: Q, userId: string, id: string, env: Env = {}, cwd = process.cwd()): Promise<
  | { ok: true; file: string; shopId: string }
  | StepNo
> {
  const actor = await requireCompanyOwner(q, userId);
  if (!actor.ok) return actor;
  const file = exportPath(companyExportDir(env, cwd), actor.shopId, id);
  if (!file) return { ok: false, status: 404, message: "That export is not on this server." };
  try {
    const info = await stat(file);
    if (!info.isFile()) return { ok: false, status: 404, message: "That export is not on this server." };
  } catch {
    return { ok: false, status: 404, message: "That export is not on this server." };
  }
  return { ok: true, file, shopId: actor.shopId };
}
