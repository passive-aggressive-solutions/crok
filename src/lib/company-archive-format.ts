/**
 * CROK company archive (CROKCO1).
 *
 * One file holds every shop-scoped table and the files that belong to those
 * rows. The plaintext is a sequence of length-prefixed frames. The bytes on
 * disk are AES-256-GCM chunks. The key is scrypt(password). The password is
 * an argument, never a command line, and it is not written into the header.
 *
 * Nightly backups stay pg_dump custom dumps with a sibling checksum. Those
 * dumps are the whole database and are not encrypted with an owner password,
 * so they are a different file. This is the format Export, Restore, and
 * Company reset share.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
} from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { dirname, join } from "node:path";

export const ARCHIVE_MAGIC = "CROKCO1\n";
export const SCRYPT_N = 16384;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
const KEY_LEN = 32;
const CHUNK = 64 * 1024;
const MAX_FRAME = 8 * 1024 * 1024;

export const OPEN_FAILED = "That export could not be opened. Check the password. Nothing was restored.";
export const TAMPERED = "That export was changed. Nothing was restored.";
export const NEWER_MIGRATION = "That export is from a newer CROK than this server. Nothing was restored.";
export const INCOMPATIBLE = "That export does not match this server's tables. Nothing was restored.";
export const OTHER_COMPANY = "That export is for a different company. Nothing was restored.";
export const EXPORT_DID_NOT_FINISH = "The export did not finish.";
export const EXPORT_FAILED_RESET = "The export did not finish. The company was not reset.";
export const NAME_MISMATCH = "Type the company name exactly. The company was not reset.";
export const NAME_BLANK = "Set the company name before a reset. The company was not reset.";
export const MFA_BAD = "That authenticator code is wrong. The company was not reset.";
export const MFA_LOCK = "Too many bad codes. Wait 15 minutes. The company was not reset.";
export const MFA_MISSING = "This account has no authenticator yet. The company was not reset.";
export const OWNER_ONLY = "Only the company owner can export, restore, or reset the company.";

export class CompanyDataError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "CompanyDataError";
    this.status = status;
  }
}

export type CompanyManifest = {
  v: 1;
  shopId: string;
  companyName: string;
  createdAt: string;
  migration: string;
  crokVersion: string;
  tables: Record<string, { rows: number; sha256: string }>;
  files: { id: string; sha256: string; bytes: number }[];
};

export type FileHeader = {
  id: string;
  sha256: string;
  bytes: number;
  filename: string;
  table: string;
  column: string;
  storageKey?: string;
  volumeId?: number;
  volumeKey?: string;
};

const KIND_ROWS = 1;
const KIND_FILE = 2;
const KIND_MANIFEST = 3;
const KIND_BYTES = 4;
const KIND_END = 5;

export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(",")}}`;
}

export function migrationRank(name: string): number {
  const match = /^(\d{4})_/.exec(name.trim());
  return match ? Number(match[1]) : 0;
}

/** An older export can restore onto this server. A newer one cannot. */
export function migrationCompatible(archiveName: string, currentName: string): boolean {
  if (!archiveName.trim() || !currentName.trim()) return false;
  return migrationRank(archiveName) <= migrationRank(currentName);
}

export function companyOwnerDecision(
  role: string | null | undefined,
): { ok: true } | { ok: false; status: 403; message: string } {
  const key = String(role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key === "owner") return { ok: true };
  return { ok: false, status: 403, message: OWNER_ONLY };
}

export function companyNameMatches(typed: string, expected: string): boolean {
  const want = expected.trim();
  return want.length > 0 && typed.trim() === want;
}

function scryptKey(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LEN, { N: n, r, p, maxmem: 128 * 1024 * 1024 }, (err, key) => {
      if (err || !key) reject(err ?? new Error("scrypt"));
      else resolve(key as Buffer);
    });
  });
}

function kdfOk(n: number, r: number, p: number): boolean {
  if (r !== 8 || p !== 1) return false;
  if (!Number.isInteger(n) || n < SCRYPT_N || n > 1 << 20) return false;
  return (n & (n - 1)) === 0;
}

function aadFor(header: string, index: number): Buffer {
  return Buffer.concat([Buffer.from(header, "utf8"), Buffer.from(String(index), "utf8")]);
}

function sealChunk(key: Buffer, header: string, index: number, plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aadFor(header, index));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  const len = Buffer.alloc(4);
  len.writeUInt32BE(ct.length + tag.length);
  return Buffer.concat([iv, len, ct, tag]);
}

function openChunk(key: Buffer, header: string, index: number, blob: Buffer): Buffer {
  const iv = blob.subarray(0, 12);
  const len = blob.readUInt32BE(12);
  const body = blob.subarray(16, 16 + len);
  if (body.length !== len || body.length < 16) throw new CompanyDataError(TAMPERED);
  const tag = body.subarray(body.length - 16);
  const ct = body.subarray(0, body.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aadFor(header, index));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function frameRows(table: string, rows: unknown[]): Buffer {
  return encodeFrame(KIND_ROWS, Buffer.from(JSON.stringify({ table, rows }), "utf8"));
}

export function frameFileHeader(header: FileHeader): Buffer {
  return encodeFrame(KIND_FILE, Buffer.from(JSON.stringify(header), "utf8"));
}

export function frameBytes(bytes: Buffer): Buffer {
  return encodeFrame(KIND_BYTES, bytes);
}

export function frameFileEnd(): Buffer {
  return encodeFrame(KIND_END, Buffer.alloc(0));
}

export function frameManifest(manifest: CompanyManifest): Buffer {
  return encodeFrame(KIND_MANIFEST, Buffer.from(JSON.stringify(manifest), "utf8"));
}

function encodeFrame(kind: number, payload: Buffer): Buffer {
  if (payload.length + 1 > MAX_FRAME) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
  const out = Buffer.alloc(5 + payload.length);
  out.writeUInt32BE(payload.length + 1, 0);
  out[4] = kind;
  payload.copy(out, 5);
  return out;
}

export async function packArchive(path: string, password: string, frames: AsyncIterable<Buffer>): Promise<void> {
  if (password.length < 12 || password.length > 256) throw new CompanyDataError(EXPORT_DID_NOT_FINISH);
  const salt = randomBytes(16);
  const header = JSON.stringify({
    v: 1,
    kdf: "scrypt",
    salt: salt.toString("base64"),
    n: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  const key = await scryptKey(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  const partial = `${path}.partial`;
  await mkdir(dirname(path), { recursive: true });
  const fh = await open(partial, "w", 0o600);
  let chunks = 0;
  try {
    await fh.write(Buffer.from(ARCHIVE_MAGIC, "utf8"));
    await fh.write(Buffer.from(`${header}\n`, "utf8"));
    let pending = Buffer.alloc(0);
    const writeChunk = async (plain: Buffer) => {
      await fh.write(sealChunk(key, header, chunks, plain));
      chunks += 1;
    };
    for await (const frame of frames) {
      pending = Buffer.concat([pending, frame]);
      while (pending.length >= CHUNK) {
        const piece = Buffer.from(pending.subarray(0, CHUNK));
        pending = Buffer.from(pending.subarray(CHUNK));
        await writeChunk(piece);
      }
    }
    if (pending.length) await writeChunk(Buffer.from(pending));
    else if (chunks === 0) await writeChunk(Buffer.alloc(0));
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => undefined);
    await rm(partial, { force: true });
    key.fill(0);
    throw err;
  }
  await fh.close();
  key.fill(0);
  await rename(partial, path);
}

type OpenFile = {
  header: FileHeader;
  hash: ReturnType<typeof createHash>;
  seen: number;
  stream: import("node:fs").WriteStream;
};

export async function unpackArchive(path: string, password: string, dest: string): Promise<CompanyManifest> {
  await rm(dest, { recursive: true, force: true });
  await mkdir(join(dest, "tables"), { recursive: true });
  await mkdir(join(dest, "files"), { recursive: true });
  const fh = await open(path, "r");
  const keyHolder: { key: Buffer | null } = { key: null };
  try {
    const magic = await readExact(fh, ARCHIVE_MAGIC.length);
    if (!magic || !magic.equals(Buffer.from(ARCHIVE_MAGIC, "utf8"))) throw new CompanyDataError(TAMPERED);
    const headerLine = await readLine(fh, 4096);
    let header: { v?: number; kdf?: string; salt?: string; n?: number; r?: number; p?: number };
    try {
      header = JSON.parse(headerLine) as typeof header;
    } catch {
      throw new CompanyDataError(TAMPERED);
    }
    if (header.v !== 1 || header.kdf !== "scrypt" || !kdfOk(Number(header.n), Number(header.r), Number(header.p))) {
      throw new CompanyDataError(TAMPERED);
    }
    let salt: Buffer;
    try {
      salt = Buffer.from(String(header.salt || ""), "base64");
    } catch {
      throw new CompanyDataError(TAMPERED);
    }
    if (salt.length !== 16) throw new CompanyDataError(TAMPERED);
    let key: Buffer;
    try {
      key = await scryptKey(password, salt, Number(header.n), Number(header.r), Number(header.p));
    } catch {
      throw new CompanyDataError(OPEN_FAILED);
    }
    keyHolder.key = key;
    const parser = new FrameParser(dest);
    let index = 0;
    let first = true;
    for (;;) {
      const head = await readExact(fh, 16);
      if (!head) break;
      if (head.length !== 16) throw new CompanyDataError(first ? OPEN_FAILED : TAMPERED);
      const len = head.readUInt32BE(12);
      if (len < 16 || len > CHUNK + 32) throw new CompanyDataError(TAMPERED);
      const rest = await readExact(fh, len);
      if (!rest || rest.length !== len) throw new CompanyDataError(TAMPERED);
      let plain: Buffer;
      try {
        plain = openChunk(key, headerLine, index, Buffer.concat([head, rest]));
      } catch (err) {
        if (err instanceof CompanyDataError) throw err;
        throw new CompanyDataError(first ? OPEN_FAILED : TAMPERED);
      }
      first = false;
      index += 1;
      await parser.push(plain);
    }
    const manifest = await parser.finish();
    key.fill(0);
    return manifest;
  } catch (err) {
    keyHolder.key?.fill(0);
    await rm(dest, { recursive: true, force: true }).catch(() => undefined);
    throw err instanceof CompanyDataError ? err : new CompanyDataError(TAMPERED);
  } finally {
    await fh.close().catch(() => undefined);
  }
}

class FrameParser {
  buf = Buffer.alloc(0);
  file: OpenFile | null = null;
  tableHash = new Map<string, ReturnType<typeof createHash>>();
  tableCount = new Map<string, number>();
  files: { id: string; sha256: string; bytes: number }[] = [];
  manifest: CompanyManifest | null = null;
  dest: string;
  constructor(dest: string) {
    this.dest = dest;
  }

  async push(plain: Buffer): Promise<void> {
    this.buf = Buffer.concat([this.buf, plain]);
    await this.drain();
  }

  async finish(): Promise<CompanyManifest> {
    if (this.buf.length !== 0 || this.file) throw new CompanyDataError(TAMPERED);
    if (!this.manifest) throw new CompanyDataError(TAMPERED);
    return this.manifest;
  }

  async drain(): Promise<void> {
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32BE(0);
      if (len < 1 || len > MAX_FRAME) throw new CompanyDataError(TAMPERED);
      if (this.buf.length < 4 + len) return;
      const kind = this.buf[4];
      const payload = Buffer.from(this.buf.subarray(5, 4 + len));
      this.buf = Buffer.from(this.buf.subarray(4 + len));
      await this.onFrame(kind ?? 0, payload);
    }
  }

  async onFrame(kind: number, payload: Buffer): Promise<void> {
    if (this.manifest) throw new CompanyDataError(TAMPERED);
    if (kind === KIND_ROWS) {
      if (this.file) throw new CompanyDataError(TAMPERED);
      const parsed = parseJson(payload) as { table?: string; rows?: unknown[] };
      const table = String(parsed.table || "");
      if (!/^[a-z_][a-z0-9_]*$/.test(table) || !Array.isArray(parsed.rows)) throw new CompanyDataError(TAMPERED);
      const hash = this.tableHash.get(table) ?? createHash("sha256");
      this.tableHash.set(table, hash);
      const stream = createWriteStream(join(this.dest, "tables", `${table}.ndjson`), { flags: "a", mode: 0o600 });
      for (const row of parsed.rows) {
        const line = canonical(row);
        hash.update(line);
        hash.update("\n");
        this.tableCount.set(table, (this.tableCount.get(table) ?? 0) + 1);
        if (!stream.write(`${line}\n`)) await once(stream, "drain");
      }
      stream.end();
      await once(stream, "finish");
      return;
    }
    if (kind === KIND_FILE) {
      if (this.file) throw new CompanyDataError(TAMPERED);
      const header = parseJson(payload) as FileHeader;
      if (!header || typeof header.id !== "string" || !/^[a-f0-9]{64}$/.test(header.sha256 || "")) {
        throw new CompanyDataError(TAMPERED);
      }
      if (!/^[a-zA-Z0-9_.:-]{1,180}$/.test(header.id)) throw new CompanyDataError(TAMPERED);
      const stream = createWriteStream(join(this.dest, "files", fileName(header.id)), { flags: "w", mode: 0o600 });
      this.file = { header, hash: createHash("sha256"), seen: 0, stream };
      return;
    }
    if (kind === KIND_BYTES) {
      if (!this.file) throw new CompanyDataError(TAMPERED);
      this.file.hash.update(payload);
      this.file.seen += payload.length;
      if (!this.file.stream.write(payload)) await once(this.file.stream, "drain");
      return;
    }
    if (kind === KIND_END) {
      if (!this.file) throw new CompanyDataError(TAMPERED);
      const openFile = this.file;
      this.file = null;
      openFile.stream.end();
      await once(openFile.stream, "finish");
      await writeFile(join(this.dest, "files", `${fileName(openFile.header.id)}.meta.json`), JSON.stringify(openFile.header), { mode: 0o600 });
      const digest = openFile.hash.digest("hex");
      if (digest !== openFile.header.sha256 || openFile.seen !== openFile.header.bytes) {
        throw new CompanyDataError(TAMPERED);
      }
      this.files.push({ id: openFile.header.id, sha256: digest, bytes: openFile.seen });
      return;
    }
    if (kind === KIND_MANIFEST) {
      if (this.file) throw new CompanyDataError(TAMPERED);
      const manifest = parseJson(payload) as CompanyManifest;
      if (!manifest || manifest.v !== 1 || typeof manifest.shopId !== "string") throw new CompanyDataError(TAMPERED);
      const tables = manifest.tables ?? {};
      for (const [table, info] of Object.entries(tables)) {
        if (!this.tableHash.has(table)) throw new CompanyDataError(TAMPERED);
        const count = this.tableCount.get(table) ?? 0;
        const digest = this.tableHash.get(table)!.digest("hex");
        if (count !== info.rows || digest !== info.sha256) throw new CompanyDataError(TAMPERED);
      }
      for (const [table, count] of this.tableCount) {
        if (!tables[table] || tables[table].rows !== count) throw new CompanyDataError(TAMPERED);
      }
      const listed = [...(manifest.files ?? [])].sort((a, b) => a.id.localeCompare(b.id));
      const got = [...this.files].sort((a, b) => a.id.localeCompare(b.id));
      if (listed.length !== got.length) throw new CompanyDataError(TAMPERED);
      for (let i = 0; i < listed.length; i += 1) {
        if (listed[i]?.id !== got[i]?.id || listed[i]?.sha256 !== got[i]?.sha256 || listed[i]?.bytes !== got[i]?.bytes) {
          throw new CompanyDataError(TAMPERED);
        }
      }
      this.manifest = manifest;
      return;
    }
    throw new CompanyDataError(TAMPERED);
  }
}

function parseJson(payload: Buffer): unknown {
  try {
    return JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    throw new CompanyDataError(TAMPERED);
  }
}

export function fileName(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

async function readExact(fh: import("node:fs/promises").FileHandle, n: number): Promise<Buffer | null> {
  const buf = Buffer.alloc(n);
  let off = 0;
  while (off < n) {
    const { bytesRead } = await fh.read(buf, off, n - off, null);
    if (bytesRead === 0) return off === 0 ? null : null;
    off += bytesRead;
  }
  return buf;
}

async function readLine(fh: import("node:fs/promises").FileHandle, max: number): Promise<string> {
  const bytes: number[] = [];
  const one = Buffer.alloc(1);
  while (bytes.length <= max) {
    const { bytesRead } = await fh.read(one, 0, 1, null);
    if (bytesRead === 0) throw new CompanyDataError(TAMPERED);
    if (one[0] === 0x0a) return Buffer.from(bytes).toString("utf8");
    bytes.push(one[0] ?? 0);
  }
  throw new CompanyDataError(TAMPERED);
}
