/**
 * Vault Compare off the main thread.
 *
 * The page posts the two files to one Web Worker. The worker decodes and sanitizes each file,
 * flattens a scene only when a 2D canvas needs it, and diffs only when Overlay or Changes is open.
 * Side by side on a WebGL browser never asks for a flat scene or a diff: two DxfViewers draw it.
 *
 * This file has no DOM and no Worker, so the message contract, the worker core, and the
 * lazy-diff gate are tested in node.
 */
import type { OverlayPart } from "./dxf-compare.ts";
import type { FlatScene } from "./dxf-flat.ts";

export const COMPARE_PROTOCOL = 1 as const;

export type CompareMode = "side" | "overlay" | "changes";

/** Which file a request is about. The page assigns them, one per fetched revision pair. */
export type FileKey = string;

export type CompareRequest =
  | { v: typeof COMPARE_PROTOCOL; id: number; op: "prepare"; key: FileKey; base64: string }
  | { v: typeof COMPARE_PROTOCOL; id: number; op: "flatten"; key: FileKey }
  | { v: typeof COMPARE_PROTOCOL; id: number; op: "diff"; older: FileKey; newer: FileKey }
  | { v: typeof COMPARE_PROTOCOL; id: number; op: "reset" };

export type CompareResponse =
  | { v: typeof COMPARE_PROTOCOL; id: number; ok: true; op: "prepare"; key: FileKey; text: string; skipped: number }
  | { v: typeof COMPARE_PROTOCOL; id: number; ok: true; op: "flatten"; key: FileKey; scene: FlatScene }
  | { v: typeof COMPARE_PROTOCOL; id: number; ok: true; op: "diff"; parts: OverlayPart[] }
  | { v: typeof COMPARE_PROTOCOL; id: number; ok: true; op: "reset" }
  | { v: typeof COMPARE_PROTOCOL; id: number; ok: false; error: string };

/** Bodies the worker hands back. Each is a fresh copy unless it says transfer. */
export type CompareReply = { response: CompareResponse; transfer: ArrayBuffer[] };

const KEY = /^[A-Za-z0-9:_-]{1,80}$/;
/** The server caps a compare body well below this. The worker refuses anything bigger. */
export const MAX_BASE64_CHARS = 96 * 1024 * 1024;

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKey(value: unknown): value is FileKey {
  return typeof value === "string" && KEY.test(value);
}

/** The worker only acts on a request that matches the contract exactly. */
export function isCompareRequest(value: unknown): value is CompareRequest {
  if (!isObj(value) || value.v !== COMPARE_PROTOCOL) return false;
  if (typeof value.id !== "number" || !Number.isSafeInteger(value.id) || value.id < 1) return false;
  switch (value.op) {
    case "prepare":
      return isKey(value.key) && typeof value.base64 === "string" && value.base64.length <= MAX_BASE64_CHARS;
    case "flatten":
      return isKey(value.key);
    case "diff":
      return isKey(value.older) && isKey(value.newer);
    case "reset":
      return true;
    default:
      return false;
  }
}

/** The page only settles a request on a response that matches the contract. */
export function isCompareResponse(value: unknown): value is CompareResponse {
  if (!isObj(value) || value.v !== COMPARE_PROTOCOL || typeof value.id !== "number") return false;
  if (value.ok === false) return typeof value.error === "string";
  if (value.ok !== true) return false;
  switch (value.op) {
    case "prepare":
      return isKey(value.key) && typeof value.text === "string" && typeof value.skipped === "number";
    case "flatten":
      return isKey(value.key) && isObj(value.scene) && Array.isArray(value.scene.groups);
    case "diff":
      return Array.isArray(value.parts);
    case "reset":
      return true;
    default:
      return false;
  }
}

/** Overlay and Changes need the diff. Side by side never does. */
export function needsDiff(mode: CompareMode): boolean {
  return mode === "overlay" || mode === "changes";
}

/** A flat scene per side is only for the 2D side-by-side canvas, when WebGL is blocked. */
export function needsFlats(mode: CompareMode, webgl: boolean): boolean {
  return mode === "side" && !webgl;
}

export type CoreDeps = {
  decode: (base64: string) => string;
  sanitize: (text: string) => { ok: boolean; text: string; skipped: number };
  build: (text: string) => Promise<FlatScene>;
  diff: (older: FlatScene, newer: FlatScene) => OverlayPart[];
};

function buffersOfParts(parts: readonly OverlayPart[]): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const part of parts) {
    for (const arr of [part.lines, part.triangles, part.points]) {
      if (arr.buffer instanceof ArrayBuffer && arr.byteLength && !out.includes(arr.buffer)) out.push(arr.buffer);
    }
  }
  return out;
}

/**
 * The worker side. It keeps the prepared text and the flat scene per file, so a Swap A/B or a
 * second mode never parses again. A diff result is transferred, not kept: the page caches it.
 */
export function createCompareCore(deps: CoreDeps) {
  const texts = new Map<FileKey, string>();
  const flats = new Map<FileKey, Promise<FlatScene>>();
  const counts = { prepare: 0, build: 0, diff: 0 };
  const flatOf = (key: FileKey): Promise<FlatScene> => {
    let pending = flats.get(key);
    if (!pending) {
      const text = texts.get(key);
      if (text == null) return Promise.reject(new Error("That file is not loaded."));
      counts.build += 1;
      pending = deps.build(text);
      flats.set(key, pending);
      pending.catch(() => flats.delete(key));
    }
    return pending;
  };
  async function handle(raw: unknown): Promise<CompareReply | null> {
    if (!isCompareRequest(raw)) {
      const id = isObj(raw) && typeof raw.id === "number" ? raw.id : 0;
      return id ? { response: { v: COMPARE_PROTOCOL, id, ok: false, error: "Bad compare request." }, transfer: [] } : null;
    }
    const req = raw;
    try {
      if (req.op === "prepare") {
        counts.prepare += 1;
        const safe = deps.sanitize(deps.decode(req.base64));
        texts.set(req.key, safe.text);
        flats.delete(req.key);
        return {
          response: { v: COMPARE_PROTOCOL, id: req.id, ok: true, op: "prepare", key: req.key, text: safe.text, skipped: safe.skipped },
          transfer: [],
        };
      }
      if (req.op === "flatten") {
        const scene = await flatOf(req.key);
        // The worker keeps its copy for a later diff, so this one is cloned, not transferred.
        return { response: { v: COMPARE_PROTOCOL, id: req.id, ok: true, op: "flatten", key: req.key, scene }, transfer: [] };
      }
      if (req.op === "diff") {
        const [older, newer] = await Promise.all([flatOf(req.older), flatOf(req.newer)]);
        counts.diff += 1;
        const parts = deps.diff(older, newer);
        return { response: { v: COMPARE_PROTOCOL, id: req.id, ok: true, op: "diff", parts }, transfer: buffersOfParts(parts) };
      }
      texts.clear();
      flats.clear();
      return { response: { v: COMPARE_PROTOCOL, id: req.id, ok: true, op: "reset" }, transfer: [] };
    } catch (err) {
      return {
        response: { v: COMPARE_PROTOCOL, id: req.id, ok: false, error: err instanceof Error ? err.message : "Could not draw those drawings." },
        transfer: [],
      };
    }
  }
  return { handle, counts };
}

type Pending = { resolve: (value: CompareResponse) => void; reject: (err: Error) => void };

/** Anything with postMessage and message events: a real Worker, or a test double. */
export type ComparePort = {
  postMessage: (message: CompareRequest) => void;
  addEventListener: (type: "message" | "error", fn: (event: { data?: unknown; message?: string }) => void) => void;
  terminate?: () => void;
};

type Body<T> = T extends unknown ? Omit<T, "v" | "id"> : never;

/** The page side: one request, one promise. A worker error fails every waiting request. */
export class CompareClient {
  private seq = 0;
  private readonly waiting = new Map<number, Pending>();
  private broken: Error | null = null;
  private closed = false;

  /** True once the worker failed to start or stopped. The page then falls back. */
  get failed(): boolean {
    return this.broken !== null && !this.closed;
  }

  private readonly port: ComparePort;

  constructor(port: ComparePort) {
    this.port = port;
    port.addEventListener("message", (event) => {
      const msg = event.data;
      if (!isCompareResponse(msg)) return;
      const row = this.waiting.get(msg.id);
      if (!row) return;
      this.waiting.delete(msg.id);
      if (msg.ok) row.resolve(msg);
      else row.reject(new Error(msg.error));
    });
    port.addEventListener("error", (event) => this.fail(new Error(event.message || "The compare worker stopped.")));
  }

  private fail(err: Error): void {
    this.broken = err;
    for (const row of this.waiting.values()) row.reject(err);
    this.waiting.clear();
  }

  request(body: Body<CompareRequest>): Promise<CompareResponse> {
    if (this.broken) return Promise.reject(this.broken);
    this.seq += 1;
    const id = this.seq;
    const msg = { ...body, v: COMPARE_PROTOCOL, id } as CompareRequest;
    return new Promise<CompareResponse>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      try {
        this.port.postMessage(msg);
      } catch (err) {
        this.waiting.delete(id);
        reject(err instanceof Error ? err : new Error("Could not reach the compare worker."));
      }
    });
  }

  close(): void {
    this.closed = true;
    this.fail(new Error("Compare closed."));
    this.port.terminate?.();
  }
}

/**
 * One compare pair. It asks the worker for the least each mode needs and caches every answer:
 * Side by side on WebGL asks for nothing past prepare, Overlay or Changes asks for one diff per
 * A/B order, and switching back and forth never asks again.
 */
export class CompareSession {
  private prepared: Promise<{ left: string; right: string }> | null = null;
  private readonly flats = new Map<FileKey, Promise<FlatScene>>();
  private readonly diffs = new Map<string, Promise<OverlayPart[]>>();

  private readonly client: Pick<CompareClient, "request">;
  readonly leftKey: FileKey;
  readonly rightKey: FileKey;
  private readonly leftBase64: string;
  private readonly rightBase64: string;

  constructor(client: Pick<CompareClient, "request">, leftKey: FileKey, rightKey: FileKey, leftBase64: string, rightBase64: string) {
    this.client = client;
    this.leftKey = leftKey;
    this.rightKey = rightKey;
    this.leftBase64 = leftBase64;
    this.rightBase64 = rightBase64;
  }

  /** The sanitized DXF text of both files, for the WebGL viewers. */
  texts(): Promise<{ left: string; right: string }> {
    if (!this.prepared) {
      const one = async (key: FileKey, base64: string) => {
        const res = await this.client.request({ op: "prepare", key, base64 });
        if (!res.ok || res.op !== "prepare") throw new Error("Could not read that drawing.");
        return res.text;
      };
      this.prepared = Promise.all([one(this.leftKey, this.leftBase64), one(this.rightKey, this.rightBase64)]).then(([left, right]) => ({
        left,
        right,
      }));
      this.prepared.catch(() => {
        this.prepared = null;
      });
    }
    return this.prepared;
  }

  flat(key: FileKey): Promise<FlatScene> {
    let pending = this.flats.get(key);
    if (!pending) {
      pending = this.texts().then(async () => {
        const res = await this.client.request({ op: "flatten", key });
        if (!res.ok || res.op !== "flatten") throw new Error("Could not draw that drawing.");
        return res.scene;
      });
      this.flats.set(key, pending);
      pending.catch(() => this.flats.delete(key));
    }
    return pending;
  }

  /** older is A. Swap A/B asks once more, then both orders are cached. */
  overlay(older: FileKey, newer: FileKey): Promise<OverlayPart[]> {
    const id = `${older}|${newer}`;
    let pending = this.diffs.get(id);
    if (!pending) {
      pending = this.texts().then(async () => {
        const res = await this.client.request({ op: "diff", older, newer });
        if (!res.ok || res.op !== "diff") throw new Error("Could not compare those drawings.");
        return res.parts;
      });
      this.diffs.set(id, pending);
      pending.catch(() => this.diffs.delete(id));
    }
    return pending;
  }

  /** What a mode needs, and nothing more. */
  async forMode(
    mode: CompareMode,
    webgl: boolean,
    swapped: boolean,
  ): Promise<{ flats: { a: FlatScene; b: FlatScene } | null; overlay: OverlayPart[] | null }> {
    const a = swapped ? this.rightKey : this.leftKey;
    const b = swapped ? this.leftKey : this.rightKey;
    if (needsDiff(mode)) return { flats: null, overlay: await this.overlay(a, b) };
    if (needsFlats(mode, webgl)) {
      const [fa, fb] = await Promise.all([this.flat(a), this.flat(b)]);
      return { flats: { a: fa, b: fb }, overlay: null };
    }
    await this.texts();
    return { flats: null, overlay: null };
  }
}
