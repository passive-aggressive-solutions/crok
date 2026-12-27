/**
 * Virus scan for a Sandbox drop, before the browser seals it.
 * Plaintext lives in a private temp file for the scan, then that file is deleted.
 * A clean scan returns a short-lived single-use ticket bound to the person,
 * the SHA-256, and the size. The plaintext and the original filename are not
 * stored and are not written to the log.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KNOX_DROP_MAX } from "./knox-scan-progress.ts";
import { requireCleanStream } from "./file-scan.ts";

/** Covers sealing and the ciphertext upload after a clean scan. */
export const KNOX_SCAN_TTL_MS = 30 * 60 * 1000;
export const KNOX_CHUNK_MAX = 1_500_000;
export const KNOX_SCAN_REFUSED = "This drop was not scanned. Nothing was kept.";

const SPOOL_PREFIX = "crok-knox-plain-";

type Spool = {
  userId: string;
  id: string;
  total: number;
  received: number;
  hash: ReturnType<typeof createHash>;
  dir: string;
  file: string;
  started: number;
};

type Ticket = {
  userId: string;
  sha256: string;
  size: number;
  expiresAt: number;
  used: boolean;
};

const spools = new Map<string, Spool>();
const tickets = new Map<string, Ticket>();
const tails = new Map<string, Promise<void>>();

export type KnoxScanChunk = {
  userId: string;
  id: string;
  offset: number;
  total: number;
  bytes: Buffer;
  done: boolean;
  now: number;
};

export type KnoxScanChunkResult = { ok: true; ticket?: string; sha256?: string; scanMs?: number };

function spoolKey(userId: string, id: string): string {
  return `${userId}\n${id}`;
}

function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  let release: () => void = () => {};
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  tails.set(key, next);
  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      release();
    }
  });
}

function plainRoots(): string[] {
  return ["/dev/shm", tmpdir()];
}

async function destroySpool(spool: Spool): Promise<void> {
  spools.delete(spoolKey(spool.userId, spool.id));
  await rm(spool.dir, { recursive: true, force: true });
}

async function sweepSpools(now: number): Promise<void> {
  for (const spool of [...spools.values()]) {
    if (now - spool.started >= KNOX_SCAN_TTL_MS) await destroySpool(spool);
  }
  for (const [id, ticket] of tickets) {
    if (ticket.used || ticket.expiresAt <= now) tickets.delete(id);
  }
}

async function dropOtherSpools(userId: string, keepId: string): Promise<void> {
  for (const spool of [...spools.values()]) {
    if (spool.userId === userId && spool.id !== keepId) await destroySpool(spool);
  }
}

async function createSpool(input: KnoxScanChunk): Promise<Spool> {
  let dir = "";
  let last: unknown;
  for (const root of plainRoots()) {
    dir = join(root, `${SPOOL_PREFIX}${randomBytes(16).toString("hex")}`);
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      last = undefined;
      break;
    } catch (err) {
      last = err;
      dir = "";
    }
  }
  if (!dir) throw last instanceof Error ? last : new Error("The virus scan could not start. Nothing was sealed.");
  const file = join(dir, "plain");
  try {
    const fh = await open(file, "wx", 0o600);
    await fh.close();
    await chmod(file, 0o600);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  return {
    userId: input.userId,
    id: input.id,
    total: input.total,
    received: 0,
    hash: createHash("sha256"),
    dir,
    file,
    started: input.now,
  };
}

/** Read the temp file into the existing scanner. The name on the wire is generic. */
export async function scanPlainFile(filePath: string, size: number): Promise<void> {
  const { createReadStream } = await import("node:fs");
  const stream = createReadStream(filePath);
  async function* yieldChunks(): AsyncGenerator<Uint8Array> {
    for await (const chunk of stream) {
      yield typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    }
  }
  try {
    await requireCleanStream(yieldChunks(), size, "upload");
  } finally {
    stream.destroy();
  }
}

function ticketRow(args: { ticket: string; userId: string; sha256: string; size: number; now: number }): Ticket {
  const row = tickets.get(args.ticket);
  if (!row || row.used || row.expiresAt <= args.now) throw new Error(KNOX_SCAN_REFUSED);
  if (row.userId !== args.userId || row.size !== args.size || row.sha256 !== args.sha256) {
    throw new Error(KNOX_SCAN_REFUSED);
  }
  return row;
}

/** A live ticket for this person, hash, and size. Does not use it up. */
export function peekKnoxScanTicket(args: { ticket: string; userId: string; sha256: string; size: number; now: number }): void {
  ticketRow(args);
}

/** Single use. A mismatch leaves the ticket unused so the real drop can still finish. */
export function consumeKnoxScanTicket(args: { ticket: string; userId: string; sha256: string; size: number; now: number }): void {
  const row = ticketRow(args);
  row.used = true;
}

export function issueKnoxScanTicket(userId: string, sha256: string, size: number, now: number): string {
  const id = randomBytes(32).toString("hex");
  tickets.set(id, { userId, sha256, size, expiresAt: now + KNOX_SCAN_TTL_MS, used: false });
  return id;
}

export function knoxScanTicketCount(): number {
  return tickets.size;
}

export async function resetKnoxScanForTests(): Promise<void> {
  for (const spool of [...spools.values()]) await destroySpool(spool);
  spools.clear();
  tickets.clear();
  tails.clear();
}

/**
 * Append one plaintext chunk. The last chunk is scanned, then the temp file is removed.
 * A clean file returns a ticket. Anything else removes the file and issues nothing.
 */
export async function writeKnoxScanChunk(
  input: KnoxScanChunk,
  scan: (filePath: string, size: number) => Promise<void>,
): Promise<KnoxScanChunkResult> {
  if (!input.userId.trim()) throw new Error(KNOX_SCAN_REFUSED);
  if (!/^[a-zA-Z0-9]{8,40}$/.test(input.id)) throw new Error("Bad drop id");
  if (!Number.isSafeInteger(input.total) || input.total <= 0 || input.total > KNOX_DROP_MAX) {
    throw new Error("500 MB max per drop.");
  }
  if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0 || input.bytes.length > KNOX_CHUNK_MAX) {
    throw new Error("Chunk is too large.");
  }
  if (!Number.isSafeInteger(input.offset) || input.offset < 0) throw new Error("The scan upload was out of order. Send the file again.");
  return withLock(input.userId, async () => {
    await sweepSpools(input.now);
    const key = spoolKey(input.userId, input.id);
    let spool = spools.get(key);
    if (!spool) {
      if (input.offset !== 0) throw new Error("The scan upload was out of order. Send the file again.");
      await dropOtherSpools(input.userId, input.id);
      spool = await createSpool(input);
      spools.set(key, spool);
    }
    if (spool.total !== input.total) {
      await destroySpool(spool);
      throw new Error(KNOX_SCAN_REFUSED);
    }
    if (input.offset !== spool.received) {
      await destroySpool(spool);
      throw new Error("The scan upload was out of order. Send the file again.");
    }
    if (spool.received + input.bytes.length > spool.total) {
      await destroySpool(spool);
      throw new Error("The scan upload is larger than the file.");
    }
    let discard = false;
    try {
      const fh = await open(spool.file, "r+");
      try {
        const wrote = await fh.write(input.bytes, 0, input.bytes.length, input.offset);
        if (wrote.bytesWritten !== input.bytes.length) throw new Error("The scan upload did not finish.");
      } finally {
        await fh.close();
      }
      spool.hash.update(input.bytes);
      spool.received += input.bytes.length;
      if (!input.done) return { ok: true as const };
      discard = true;
      if (spool.received !== spool.total) throw new Error("The scan upload was incomplete. Nothing was sealed.");
      const started = Date.now();
      await scan(spool.file, spool.total);
      const scanMs = Math.max(0, Date.now() - started);
      const sha256 = spool.hash.digest("hex");
      const ticket = issueKnoxScanTicket(input.userId, sha256, spool.total, input.now);
      return { ok: true as const, ticket, sha256, scanMs };
    } catch (err) {
      discard = true;
      throw err;
    } finally {
      if (discard) await destroySpool(spool);
    }
  });
}

/**
 * Keep a drop only after the ticket is accepted. Any failure deletes the host object
 * and does not record the row.
 */
export async function commitScannedKnoxDrop(args: {
  accept: () => void;
  removeObject: () => Promise<void>;
  record: () => Promise<void>;
}): Promise<void> {
  try {
    args.accept();
  } catch (err) {
    await args.removeObject();
    throw err;
  }
  try {
    await args.record();
  } catch (err) {
    await args.removeObject();
    throw err;
  }
}

/** Where an abandoned scan file would sit. Tests use this to prove the plaintext is gone. */
export function knoxPlainRoots(): string[] {
  return plainRoots();
}
