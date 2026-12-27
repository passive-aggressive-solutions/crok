import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { backingSize, blitShift } from "./compare-canvas.ts";
import { inlineCore } from "./compare-core-inline.ts";
import {
  COMPARE_PROTOCOL,
  CompareClient,
  CompareSession,
  createCompareCore,
  isCompareRequest,
  isCompareResponse,
  needsDiff,
  needsFlats,
  type CompareRequest,
  type CompareResponse,
  type ComparePort,
  type CoreDeps,
} from "./compare-protocol.ts";
import type { FlatScene } from "./dxf-flat.ts";

const synthetic = readFileSync(
  new URL("./fixtures/basic-view-synthetic.dxf", import.meta.url),
  "utf8",
);
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

/** A second synthetic drawing: the first one plus one extra line on its own layer. */
const extra = synthetic.replace(
  /0\nENDSEC\n0\nEOF/,
  "0\nLINE\n8\nADDED\n10\n0\n20\n0\n11\n5\n21\n5\n0\nENDSEC\n0\nEOF",
);

function stubScene(tag: number): FlatScene {
  return {
    groups: [
      {
        layer: `L${tag}`,
        color: "#000000",
        lines: Float32Array.from([0, 0, tag, tag]),
        triangles: new Float32Array(0),
        points: new Float32Array(0),
      },
    ],
    layers: [{ name: `L${tag}`, visible: true, color: "#000000" }],
    bounds: { minX: 0, maxX: tag, minY: 0, maxY: tag },
    segments: 1,
    triangles: 0,
  };
}

function stubDeps(): CoreDeps & { calls: { build: number; diff: number } } {
  const calls = { build: 0, diff: 0 };
  return {
    calls,
    decode: (s) => Buffer.from(s, "base64").toString("utf8"),
    sanitize: (text) => ({ ok: true, text, skipped: 0 }),
    build: async (text) => {
      calls.build += 1;
      return stubScene(text.length);
    },
    diff: () => {
      calls.diff += 1;
      return [
        {
          kind: "onlyB",
          layer: "L",
          lines: Float32Array.from([0, 0, 1, 1]),
          triangles: new Float32Array(0),
          points: new Float32Array(0),
        },
      ];
    },
  };
}

/** Wires a CompareClient straight to a core, the way postMessage would, with a structured clone. */
function loopback(
  core: ReturnType<typeof createCompareCore>,
  log: CompareRequest[] = [],
): { client: CompareClient; log: CompareRequest[] } {
  const listeners: ((event: { data?: unknown }) => void)[] = [];
  const port: ComparePort = {
    postMessage: (message) => {
      const copy = structuredClone(message);
      log.push(copy);
      void core.handle(copy).then((reply) => {
        if (reply) for (const fn of listeners) fn({ data: structuredClone(reply.response) });
      });
    },
    addEventListener: (type, fn) => {
      if (type === "message") listeners.push(fn);
    },
  };
  return { client: new CompareClient(port), log };
}

describe("compare worker message contract", () => {
  it("accepts only well-formed requests", () => {
    const ok: unknown[] = [
      { v: 1, id: 1, op: "prepare", key: "left", base64: "AA==" },
      { v: 1, id: 2, op: "flatten", key: "right" },
      { v: 1, id: 3, op: "diff", older: "left", newer: "right" },
      { v: 1, id: 4, op: "reset" },
    ];
    for (const msg of ok) assert.equal(isCompareRequest(msg), true, JSON.stringify(msg));
    const bad: unknown[] = [
      null,
      "prepare",
      { v: 2, id: 1, op: "reset" },
      { v: 1, id: 0, op: "reset" },
      { v: 1, id: 1.5, op: "reset" },
      { v: 1, id: 1, op: "eval" },
      { v: 1, id: 1, op: "flatten", key: "../etc/passwd" },
      { v: 1, id: 1, op: "flatten", key: "" },
      { v: 1, id: 1, op: "prepare", key: "left", base64: 5 },
      { v: 1, id: 1, op: "diff", older: "left" },
    ];
    for (const msg of bad) assert.equal(isCompareRequest(msg), false, JSON.stringify(msg));
  });

  it("accepts only well-formed responses", () => {
    assert.equal(isCompareResponse({ v: 1, id: 1, ok: false, error: "x" }), true);
    assert.equal(isCompareResponse({ v: 1, id: 1, ok: true, op: "diff", parts: [] }), true);
    assert.equal(
      isCompareResponse({
        v: 1,
        id: 1,
        ok: true,
        op: "prepare",
        key: "left",
        text: "",
        skipped: 0,
      }),
      true,
    );
    assert.equal(
      isCompareResponse({
        v: 1,
        id: 1,
        ok: true,
        op: "flatten",
        key: "left",
        scene: { groups: [] },
      }),
      true,
    );
    assert.equal(isCompareResponse({ v: 1, id: 1, ok: true, op: "flatten", key: "left" }), false);
    assert.equal(isCompareResponse({ v: 1, id: 1, ok: false }), false);
    assert.equal(isCompareResponse({ id: 1, ok: true, op: "reset" }), false);
  });

  it("answers a bad request with an error for that id, and ignores one with no id", async () => {
    const core = createCompareCore(stubDeps());
    const reply = await core.handle({ v: COMPARE_PROTOCOL, id: 7, op: "nope" });
    assert.deepEqual(reply?.response, { v: 1, id: 7, ok: false, error: "Bad compare request." });
    assert.equal(await core.handle({ op: "reset" }), null);
  });

  it("refuses to flatten a file it was never given", async () => {
    const core = createCompareCore(stubDeps());
    const reply = await core.handle({ v: 1, id: 1, op: "flatten", key: "left" });
    assert.equal(reply?.response.ok, false);
  });

  it("keeps flat scenes, clones them out, and transfers the diff", async () => {
    const deps = stubDeps();
    const core = createCompareCore(deps);
    await core.handle({ v: 1, id: 1, op: "prepare", key: "left", base64: b64("aaa") });
    await core.handle({ v: 1, id: 2, op: "prepare", key: "right", base64: b64("bbbbb") });
    const flat = await core.handle({ v: 1, id: 3, op: "flatten", key: "left" });
    assert.equal(flat?.response.ok, true);
    assert.deepEqual(flat?.transfer, [], "the worker keeps its copy for a later diff");
    const diff = await core.handle({ v: 1, id: 4, op: "diff", older: "left", newer: "right" });
    assert.equal(
      diff?.response.ok && diff.response.op === "diff" ? diff.response.parts.length : -1,
      1,
    );
    assert.ok((diff?.transfer.length ?? 0) > 0, "diff buffers move to the page instead of copying");
    await core.handle({ v: 1, id: 5, op: "diff", older: "right", newer: "left" });
    assert.equal(deps.calls.build, 2, "each file is parsed once, swap included");
    assert.equal(deps.calls.diff, 2);
    await core.handle({ v: 1, id: 6, op: "reset" });
    assert.equal(
      (await core.handle({ v: 1, id: 7, op: "flatten", key: "left" }))?.response.ok,
      false,
    );
  });

  it("runs the real parser and diff on synthetic drawings, with fonts", async () => {
    const core = inlineCore();
    const { client } = loopback(core);
    const session = new CompareSession(client, "left", "right", b64(synthetic), b64(extra));
    const side = await session.forMode("side", false, false);
    assert.ok(
      side.flats && side.flats.a.segments > 0 && side.flats.b.segments > side.flats.a.segments,
    );
    const over = await session.forMode("overlay", true, false);
    const added = over.overlay?.filter((part) => part.kind === "onlyB") ?? [];
    assert.deepEqual(
      added.map((part) => part.layer),
      ["ADDED"],
    );
    assert.ok(added[0]!.lines instanceof Float32Array && added[0]!.lines.length === 4);
    assert.equal(core.counts.build, 2);
  });
});

describe("lazy diff gate", () => {
  it("only Overlay and Changes need the diff, and only a blocked-WebGL side by side needs flat scenes", () => {
    assert.equal(needsDiff("side"), false);
    assert.equal(needsDiff("overlay"), true);
    assert.equal(needsDiff("changes"), true);
    assert.equal(needsFlats("side", true), false);
    assert.equal(needsFlats("side", false), true);
    assert.equal(needsFlats("overlay", false), false);
  });

  it("side by side on WebGL never flattens or diffs; Overlay diffs once and Changes reuses it", async () => {
    const deps = stubDeps();
    const { client, log } = loopback(createCompareCore(deps));
    const session = new CompareSession(client, "left", "right", b64("aaa"), b64("bbbbb"));
    const ops = () => log.map((msg) => msg.op).join(",");

    const side = await session.forMode("side", true, false);
    assert.deepEqual(side, { flats: null, overlay: null });
    assert.equal(ops(), "prepare,prepare");
    assert.equal(deps.calls.build, 0);
    assert.equal(deps.calls.diff, 0);

    const over = await session.forMode("overlay", true, false);
    assert.equal(over.overlay?.length, 1);
    const changes = await session.forMode("changes", true, false);
    assert.strictEqual(changes.overlay, over.overlay, "Changes reads the cached diff");
    await session.forMode("side", true, false);
    await session.forMode("overlay", true, false);
    assert.equal(ops(), "prepare,prepare,diff");
    assert.equal(deps.calls.diff, 1);

    await session.forMode("overlay", true, true);
    await session.forMode("changes", true, true);
    assert.equal(
      ops(),
      "prepare,prepare,diff,diff",
      "Swap A/B diffs once more, then that order is cached too",
    );
    const swappedDiff = log.at(-1);
    assert.deepEqual(swappedDiff?.op === "diff" ? [swappedDiff.older, swappedDiff.newer] : [], [
      "right",
      "left",
    ]);
    assert.equal(deps.calls.build, 2, "the worker parsed each file once");
  });

  it("asks for flat scenes only when WebGL is blocked, and only once", async () => {
    const deps = stubDeps();
    const { client, log } = loopback(createCompareCore(deps));
    const session = new CompareSession(client, "left", "right", b64("aaa"), b64("bbbbb"));
    await session.forMode("side", false, false);
    await session.forMode("side", false, true);
    assert.equal(log.filter((msg) => msg.op === "flatten").length, 2);
    assert.equal(log.filter((msg) => msg.op === "diff").length, 0);
  });

  it("fails every waiting request when the worker dies, and says it failed", async () => {
    let onError: ((event: { message?: string }) => void) | null = null;
    const port: ComparePort = {
      postMessage: () => undefined,
      addEventListener: (type, fn) => {
        if (type === "error") onError = fn;
      },
    };
    const client = new CompareClient(port);
    const pending = client.request({ op: "reset" });
    onError!({ message: "blocked by CSP" });
    await assert.rejects(pending, /blocked by CSP/);
    assert.equal(client.failed, true);
    await assert.rejects(client.request({ op: "reset" }));
  });

  it("matches responses by id and ignores strangers", async () => {
    let listener: ((event: { data?: unknown }) => void) | null = null;
    const sent: CompareRequest[] = [];
    const port: ComparePort = {
      postMessage: (msg) => sent.push(msg),
      addEventListener: (type, fn) => {
        if (type === "message") listener = fn;
      },
    };
    const client = new CompareClient(port);
    const a = client.request({ op: "reset" });
    const b = client.request({ op: "reset" });
    listener!({ data: { hello: "world" } });
    listener!({ data: { v: 1, id: 99, ok: true, op: "reset" } });
    listener!({
      data: { v: 1, id: sent[1]!.id, ok: false, error: "nope" } satisfies CompareResponse,
    });
    listener!({ data: { v: 1, id: sent[0]!.id, ok: true, op: "reset" } satisfies CompareResponse });
    assert.equal((await a).ok, true);
    await assert.rejects(b, /nope/);
  });
});

describe("compare canvas", () => {
  it("shifts the cached frame while panning and scales it while the wheel turns", () => {
    const drawn = { cx: 10, cy: 5, scale: 2 };
    assert.deepEqual(blitShift(drawn, { cx: 10, cy: 5, scale: 2 }, 1, 100, 50), {
      dx: 0,
      dy: 0,
      k: 1,
    });
    assert.deepEqual(blitShift(drawn, { cx: 12, cy: 4, scale: 2 }, 2, 100, 50), {
      dx: -8,
      dy: -4,
      k: 1,
    });
    // Zoom 2x about the center: the frame doubles and its center stays put.
    assert.deepEqual(blitShift(drawn, { cx: 10, cy: 5, scale: 4 }, 1, 100, 50), {
      dx: -50,
      dy: -25,
      k: 2,
    });
  });

  it("resizes the backing store only when the box or pixel ratio changes", () => {
    assert.deepEqual(backingSize(300, 200, 2, { width: 600, height: 400 }), {
      width: 600,
      height: 400,
      changed: false,
    });
    assert.equal(backingSize(301, 200, 2, { width: 600, height: 400 }).changed, true);
    assert.equal(backingSize(300, 200, 1, { width: 600, height: 400 }).changed, true);
  });

  it("keeps pointer moves out of React and off the parse path", () => {
    const view = read("../../components/drawing-compare.tsx");
    const canvas = read("./compare-canvas.ts");
    assert.doesNotMatch(view, /onPointerMove/, "no React state per pointer move");
    assert.doesNotMatch(
      view,
      /diffFlatScenes|buildFlatScene|sanitizeDxfForViewer/,
      "parse and diff live in the worker",
    );
    assert.match(view, /session\.forMode\(mode, webgl, swapped\)/);
    assert.match(canvas, /requestAnimationFrame/);
    assert.match(canvas, /drawImage\(this\.snapshot\.canvas/);
  });

  it("side by side uses two WebGL DxfViewers with the same fonts as Preview", () => {
    const view = read("../../components/drawing-compare.tsx");
    assert.match(view, /import\("dxf-viewer"\)/);
    assert.match(view, /fonts: viewerFontUrls\(\)/);
    assert.match(view, /Subscribe\("viewChanged"/);
    assert.match(view, /workerFactory: dxfViewerWorker/);
  });
});

describe("worker CSP", () => {
  it("allows same-origin workers only", () => {
    const headers = read("../../../server/middleware/crok-security-headers.ts");
    const csp = /"content-security-policy": "([^"]+)"/.exec(headers)?.[1] ?? "";
    assert.match(csp, /(^|; )worker-src 'self'($|;)/);
    assert.doesNotMatch(csp, /worker-src[^;]*(blob:|data:|\*|https?:)/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.match(csp, /object-src 'none'/);
  });

  it("starts each worker from a bundled same-origin module, never a blob", () => {
    const workers = read("./compare-workers.ts");
    assert.match(
      workers,
      /new Worker\(new URL\("\.\/compare\.worker\.ts", import\.meta\.url\), \{ type: "module"/,
    );
    assert.match(
      workers,
      /new Worker\(new URL\("\.\/dxf-viewer\.worker\.ts", import\.meta\.url\), \{ type: "module"/,
    );
    assert.doesNotMatch(workers, /createObjectURL|new Worker\((?!new URL\()/);
    assert.match(read("./compare.worker.ts"), /inlineCore\(\)/);
    assert.match(read("./compare-core-inline.ts"), /diffFlatScenes/);
  });
});

describe("triangle fill", () => {
  it("fills in chunks and skips off-screen triangles", async () => {
    const { fillTriangles, FILL_CHUNK } = await import("./dxf-flat.ts");
    let fills = 0;
    let paths = 0;
    const ctx = {
      beginPath: () => (paths += 1),
      moveTo: () => undefined,
      lineTo: () => undefined,
      closePath: () => undefined,
      fill: () => (fills += 1),
    };
    const n = FILL_CHUNK * 3 + 5;
    const t = new Float32Array(n * 6 + 6);
    for (let i = 0; i < n; i += 1) t.set([1, 1, 2, 1, 1, 2], i * 6);
    t.set([-50, -50, -40, -50, -50, -40], n * 6);
    const id = (v: number) => v;
    assert.equal(fillTriangles(ctx, t, id, id, 100, 100), n);
    assert.equal(fills, 4);
    assert.equal(paths, 4);
  });
});
