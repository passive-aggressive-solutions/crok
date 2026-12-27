import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  applyClassFor,
  buildPickIndex,
  checkMarkInput,
  cloudScallops,
  fingerprintOf,
  markAtScreen,
  markLabel,
  MARK_KINDS,
  MARK_STYLE,
  paintMarks,
  pickEntry,
  rectPoints,
  type MarkCanvas,
  type MarkView,
  type ViewProjector,
} from "./markup-shapes.ts";

/** A small generic plan: walls, a circle, a polyline, labels, a block insert, and one paper-space item. */
function dxf(): string {
  const rec = (...lines: (string | number)[]) => lines.join("\n") + "\n";
  return [
    rec(0, "SECTION", 2, "ENTITIES"),
    rec(0, "LINE", 5, "1A", 8, "WALLS", 10, 0, 20, 0, 11, 100, 21, 0),
    rec(0, "LINE", 5, "1B", 8, "WALLS", 10, 100, 20, 0, 11, 100, 21, 60),
    rec(0, "CIRCLE", 5, "1C", 8, "EQUIP", 10, 50, 20, 30, 40, 10),
    rec(0, "LWPOLYLINE", 5, "1D", 8, "DUCT", 70, 1, 10, 10, 20, 10, 10, 30, 20, 10, 10, 30, 20, 20, 10, 10, 20, 20),
    rec(0, "TEXT", 5, "1E", 8, "TEXT", 10, 20, 20, 40, 40, 4, 1, "Sheet 1 of 3"),
    rec(0, "MTEXT", 5, "1F", 8, "TEXT", 10, 20, 20, 55, 40, 3, 71, 1, 1, "Line one\\PLine two"),
    rec(0, "MTEXT", 5, "20", 8, "TEXT", 10, 20, 20, 5, 40, 3, 71, 1, 1, "Plain note"),
    rec(0, "INSERT", 5, "21", 8, "EQUIP", 2, "VALVE", 10, 80, 20, 10),
    rec(0, "TEXT", 5, "22", 8, "TEXT", 67, 1, 10, 20, 20, 40, 40, 4, 1, "Layout only"),
    rec(0, "DIMENSION", 5, "23", 8, "DIMS", 10, 0, 20, -5, 11, 50, 21, -6),
    rec(0, "ENDSEC"),
    rec(0, "EOF"),
  ].join("");
}

const view: ViewProjector = { toScreen: (x, y) => ({ x: x * 4 + 20, y: 300 - y * 4 }), toWorld: (px, py) => ({ x: (px - 20) / 4, y: (300 - py) / 4 }) };

function mark(over: Partial<MarkView> & Pick<MarkView, "kind" | "id" | "seq">): MarkView {
  return {
    handle: null, entityType: null, entityLayer: null, fingerprint: null, geometry: {}, payload: {}, applyClass: "auto", state: "open", reviewNote: "",
    ...over,
  };
}

type Call = [string, ...unknown[]];
function recorder() {
  const calls: Call[] = [];
  const fills = new Set<string>();
  const strokes = new Set<string>();
  const dashes: number[][] = [];
  const ctx = {
    _fill: "", _stroke: "", lineWidth: 1, font: "", textBaseline: "alphabetic", textAlign: "left",
    set fillStyle(v: string) { this._fill = v; fills.add(v); },
    get fillStyle() { return this._fill; },
    set strokeStyle(v: string) { this._stroke = v; strokes.add(v); },
    get strokeStyle() { return this._stroke; },
    save: () => calls.push(["save"]), restore: () => calls.push(["restore"]),
    setLineDash: (d: number[]) => { dashes.push(d); calls.push(["dash", d]); },
    beginPath: () => calls.push(["begin"]), moveTo: () => calls.push(["move"]), lineTo: () => calls.push(["line"]),
    quadraticCurveTo: () => calls.push(["quad"]), closePath: () => calls.push(["close"]), stroke: () => calls.push(["stroke"]),
    fill: () => calls.push(["fill"]), fillRect: () => calls.push(["fillRect"]), strokeRect: () => calls.push(["strokeRect"]),
    fillText: (t: string) => calls.push(["text", t]), measureText: (t: string) => ({ width: t.length * 6 }),
  };
  return { ctx: ctx as unknown as MarkCanvas, calls, fills, strokes, dashes, texts: () => calls.filter((c) => c[0] === "text").map((c) => String(c[1])) };
}

describe("drawing markup shapes", () => {
  it("indexes the ENTITIES section with hex handles and leaves paper space out", () => {
    const index = buildPickIndex(dxf());
    const handles = index.map((e) => e.handle);
    assert.ok(handles.includes("1E") && handles.includes("21") && handles.includes("23"));
    assert.ok(!handles.includes("22"), "a layout-only text item is not pickable");
    const text = index.find((e) => e.handle === "1E")!;
    assert.equal(text.text, "Sheet 1 of 3");
    assert.ok(text.box.maxX - text.box.minX > 20 && text.box.maxY - text.box.minY === 4);
    assert.match(text.fingerprint, /^[0-9a-f]{16}$/);
  });

  it("fingerprints the same entity the same way and a changed one differently", () => {
    assert.equal(fingerprintOf("TEXT|T|1:a"), fingerprintOf("TEXT|T|1:a"));
    assert.notEqual(fingerprintOf("TEXT|T|1:a"), fingerprintOf("TEXT|T|1:b"));
    const a = buildPickIndex(dxf()).find((e) => e.handle === "1E")!;
    const b = buildPickIndex(dxf().replace("Sheet 1 of 3", "Sheet 1 of 4")).find((e) => e.handle === "1E")!;
    assert.notEqual(a.fingerprint, b.fingerprint);
  });

  it("picks the nearest item, a ring for a circle, and text only when asked", () => {
    const index = buildPickIndex(dxf());
    assert.equal(pickEntry(index, 50, 0.4, 2, "any")?.handle, "1A", "a point near a wall");
    assert.equal(pickEntry(index, 50, 19.8, 2, "any")?.handle, "1C", "the ring of the circle, not its middle");
    assert.equal(pickEntry(index, 50, 30, 2, "any")?.handle === "1C", false, "the middle of a circle is not a hit");
    assert.equal(pickEntry(index, 30, 41, 1, "text")?.handle, "1E");
    assert.equal(pickEntry(index, 50, 0.4, 2, "text"), null, "a wall is not text");
    assert.equal(pickEntry(index, 80.5, 10.5, 2, "any")?.handle, "21", "a block insert is picked by its point");
    assert.equal(pickEntry(index, 30, 41, 1, "text", new Set(["TEXT"])), null, "a hidden layer is skipped");
  });

  it("works out how a mark can be applied, from the target and not from the screen", () => {
    assert.equal(applyClassFor("change_text", "TEXT", {}), "auto");
    assert.equal(applyClassFor("change_text", "ATTRIB", {}), "auto");
    assert.equal(applyClassFor("change_text", "MTEXT", { oldText: "Plain note" }), "auto");
    assert.equal(applyClassFor("change_text", "MTEXT", { oldText: "Line one\\PLine two" }), "manual");
    assert.equal(applyClassFor("change_text", "LINE", {}), "manual");
    assert.equal(applyClassFor("delete", "LINE", {}), "auto");
    assert.equal(applyClassFor("delete", "INSERT", {}), "assisted");
    assert.equal(applyClassFor("delete", "DIMENSION", {}), "manual");
    assert.equal(applyClassFor("note", null, {}), "manual");
    assert.equal(applyClassFor("note", null, { placeInDrawing: true }), "auto");
    assert.equal(applyClassFor("cloud", null, {}), "auto");
  });

  it("checks a mark from the screen and refuses what is not valid", () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 4 };
    const ok = checkMarkInput({ kind: "change_text", handle: "1E", entityType: "text", fingerprint: "0123456789abcdef", geometry: { box }, payload: { oldText: "A", newText: "  B\u0000 " } });
    assert.ok(ok.ok && ok.value.payload.newText === "B" && ok.value.entityType === "TEXT");
    const bad = (raw: unknown) => {
      const r = checkMarkInput(raw);
      return r.ok ? "ok" : r.message;
    };
    assert.match(bad({ kind: "freehand" }), /not available/);
    assert.match(bad({ kind: "move" }), /not available/);
    assert.match(bad({ kind: "delete", handle: "ZZ", geometry: { box } }), /handle/);
    assert.match(bad({ kind: "delete", geometry: { box } }), /Pick a drawing item/);
    assert.match(bad({ kind: "delete", handle: "1A", geometry: { box: { minX: NaN, minY: 0, maxX: 1, maxY: 1 } } }), /no position/);
    assert.match(bad({ kind: "change_text", handle: "1A", entityType: "LINE", geometry: { box }, payload: { newText: "x" } }), /Only text/);
    assert.match(bad({ kind: "change_text", handle: "1E", entityType: "TEXT", geometry: { box }, payload: { oldText: "A", newText: "A" } }), /same/);
    assert.match(bad({ kind: "change_text", handle: "1E", entityType: "TEXT", geometry: { box }, payload: { oldText: "A", newText: "" } }), /Type the new text/);
    assert.match(bad({ kind: "delete", handle: "1A", fingerprint: "nope", geometry: { box } }), /could not be read/);
    assert.match(bad({ kind: "note", geometry: { at: { x: 1, y: 1 } }, payload: { text: " " } }), /Type the note/);
    assert.match(bad({ kind: "cloud", geometry: { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } }), /3 to 200/);
    assert.match(bad({ kind: "cloud", geometry: { points: Array.from({ length: 201 }, (_, i) => ({ x: i, y: i })) } }), /3 to 200/);
    assert.equal(bad({ kind: "cloud", geometry: { points: rectPoints({ x: 0, y: 0 }, { x: 5, y: 5 }) }, payload: { tag: "R2" } }), "ok");
    const note = checkMarkInput({ kind: "note", geometry: { at: { x: 1, y: 2 } }, payload: { text: "Check clearance", placeInDrawing: "yes" } });
    assert.ok(note.ok && note.value.payload.placeInDrawing === false, "only a true boolean turns it on");
  });

  it("gives each kind its own look and words, so color tells nothing", () => {
    const looks = MARK_KINDS.map((k) => MARK_STYLE[k].look);
    assert.equal(new Set(looks).size, MARK_KINDS.length);
    assert.equal(new Set(MARK_KINDS.map((k) => MARK_STYLE[k].badge)).size, MARK_KINDS.length);
    assert.equal(new Set(MARK_KINDS.map((k) => MARK_STYLE[k].label)).size, MARK_KINDS.length);
    assert.equal(markLabel(mark({ id: "1", seq: 3, kind: "change_text", payload: { newText: "Sheet 2" } })), '#3 CHANGE TEXT to "Sheet 2"');
    assert.equal(markLabel(mark({ id: "1", seq: 4, kind: "delete" })), "#4 DELETE");
    assert.equal(markLabel(mark({ id: "1", seq: 5, kind: "cloud", payload: { tag: "R2" } })), "#5 CLOUD R2");
    assert.equal(markLabel(mark({ id: "1", seq: 6, kind: "note", payload: { text: "Check clearance" }, state: "conflict" })), "#6 NOTE: Check clearance · ! CHANGED SINCE");
  });

  it("paints each kind with its own dash, shape, badge, and label, in one ink", () => {
    const box = { minX: 20, minY: 40, maxX: 44, maxY: 44 };
    const marks: MarkView[] = [
      mark({ id: "1", seq: 1, kind: "change_text", geometry: { box }, payload: { newText: "Sheet 2" } }),
      mark({ id: "2", seq: 2, kind: "delete", geometry: { box: { minX: 0, minY: 0, maxX: 100, maxY: 0 } } }),
      mark({ id: "3", seq: 3, kind: "note", geometry: { at: { x: 60, y: 50 }, to: { x: 50, y: 40 } }, payload: { text: "Check" } }),
      mark({ id: "4", seq: 4, kind: "cloud", geometry: { points: rectPoints({ x: 10, y: 10 }, { x: 40, y: 30 }) }, payload: { tag: "R2" } }),
    ];
    const r = recorder();
    paintMarks(r.ctx, marks, view, { selectedId: "4" });
    const texts = r.texts();
    for (const expected of ["#1 CHANGE TEXT", "#2 DELETE", "#3 NOTE", "> #4 CLOUD R2"]) {
      assert.ok(texts.some((t) => t.startsWith(expected)), `label ${expected} in ${texts.join(" | ")}`);
    }
    for (const badge of ["T", "X", "N", "C"]) assert.ok(texts.includes(badge), `badge ${badge}`);
    const dashSet = new Set(r.dashes.map((d) => d.join(",")));
    assert.ok(dashSet.has("6,3"), "delete is dashed");
    assert.ok(dashSet.has("2,3"), "the note leader is dotted");
    assert.ok(dashSet.has(""), "text and cloud are solid");
    assert.ok(r.calls.some((c) => c[0] === "quad"), "the cloud is scalloped");
    assert.deepEqual([...r.strokes].sort(), ["#111111", "#ffffff"], "one ink and one halo, no other color");
    assert.deepEqual([...r.fills].sort(), ["#111111", "#ffffff"]);
  });

  it("scallops outward on both winding orders", () => {
    const sq = rectPoints({ x: 0, y: 0 }, { x: 56, y: 56 });
    const cw = cloudScallops(sq);
    const ccw = cloudScallops([...sq].reverse());
    assert.ok(cw.length >= 16 && ccw.length === cw.length);
    for (const run of [cw, ccw]) {
      const cx = 28, cy = 28;
      for (const s of run) {
        const mid = { x: (s.from.x + s.to.x) / 2, y: (s.from.y + s.to.y) / 2 };
        assert.ok(Math.hypot(s.ctrl.x - cx, s.ctrl.y - cy) > Math.hypot(mid.x - cx, mid.y - cy), "the control point sits outside the edge");
      }
    }
  });

  it("finds the mark under a screen point, newest on top", () => {
    const a = mark({ id: "1", seq: 1, kind: "delete", geometry: { box: { minX: 0, minY: 0, maxX: 20, maxY: 10 } } });
    const b = mark({ id: "2", seq: 2, kind: "cloud", geometry: { points: rectPoints({ x: 5, y: 2 }, { x: 15, y: 8 }) } });
    const p = view.toScreen(10, 5);
    assert.equal(markAtScreen([a, b], view, p.x, p.y)?.id, "2");
    assert.equal(markAtScreen([a], view, p.x, p.y)?.id, "1");
    assert.equal(markAtScreen([a, b], view, 900, 900), null);
  });

  it("is wired into the viewer and keeps its legend in words", () => {
    const preview = readFileSync(new URL("../../components/drawing-preview.tsx", import.meta.url), "utf8");
    assert.match(preview, /<MarkupSurface/);
    assert.match(preview, /getProjector/);
    const surface = readFileSync(new URL("../../components/drawing-markup.tsx", import.meta.url), "utf8");
    assert.match(surface, /MarkupLegend/);
    assert.match(surface, /ContextMenu/);
    assert.match(surface, /Dialog/);
    assert.match(surface, /Submit to the CAD group/);
    assert.match(surface, /aria-pressed/);
    assert.doesNotMatch(surface, /overflow-(y-)?(auto|scroll)/, "no scroll inside a scroll");
  });
});
