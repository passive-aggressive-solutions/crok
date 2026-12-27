import { test } from "node:test";
import assert from "node:assert/strict";
import { itemKind, parseDrawers, LINK_CUBBY_JSON_MAX, LINK_CUBBY_MAX_ITEMS } from "./link-cubby-core.ts";
import {
  bayPage,
  captureScreenSet,
  orderBayItems,
  orderBays,
  parseSaucerPrefs,
  planScreenSet,
  recordUse,
  searchSaved,
  togglePin,
} from "./link-cubby-saucer-core.ts";

const now = Date.UTC(2026, 11, 10);
const item = (id: string, url: string, extra: Record<string, unknown> = {}) => ({ id, title: `T ${id}`, url, type: "page", addedAt: 1, ...extra });

test("old rows parse with no rewrite and read as link or place", () => {
  const r = parseDrawers([{ id: "d", name: "A", hue: 10, items: [item("a", "/jobs/1"), item("b", "https://example.com/")] }]);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.drawers[0]!.items[0]!.kind, undefined);
  assert.equal(itemKind(r.drawers[0]!.items[0]!), "place");
  assert.equal(itemKind(r.drawers[0]!.items[1]!), "link");
});

test("typed items: place strips embed/split, file and screenset need app paths", () => {
  const r = parseDrawers([{
    id: "d", name: "A", hue: 10, items: [
      item("p", "/estimates/9?tab=lines&embed=1&split=%2Fjobs", { kind: "place" }),
      item("f", "/files/open/42", { kind: "file" }),
      item("s", "/windows", { kind: "screenset", panes: ["/windows?embed=1", "/estimates/9"], pins: [true] }),
    ],
  }]);
  assert.ok(r.ok);
  if (!r.ok) return;
  const [p, f, s] = r.drawers[0]!.items;
  assert.equal(p!.url, "/estimates/9?tab=lines");
  assert.equal(f!.kind, "file");
  assert.deepEqual(s!.panes, ["/windows", "/estimates/9"]);
  assert.deepEqual(s!.pins, [true, false]);
  assert.equal(parseDrawers([{ id: "d", name: "A", hue: 1, items: [item("x", "https://e.com/", { kind: "file" })] }]).ok, false);
  assert.equal(parseDrawers([{ id: "d", name: "A", hue: 1, items: [item("x", "/a", { kind: "rocket" })] }]).ok, false);
  assert.equal(parseDrawers([{ id: "d", name: "A", hue: 1, items: [item("x", "/a", { kind: "screenset", panes: [] })] }]).ok, false);
  assert.equal(parseDrawers([{ id: "d", name: "A", hue: 1, items: [item("x", "/a", { kind: "place", panes: ["/b"] })] }]).ok, false);
});

test("no migration: 40 items per bay and the 480 KB cap still hold for typed items", () => {
  const many = Array.from({ length: LINK_CUBBY_MAX_ITEMS + 1 }, (_, i) => item(`i${i}`, "/jobs", { kind: "place" }));
  assert.equal(parseDrawers([{ id: "d", name: "A", hue: 1, items: many }]).ok, false);
  const big = Array.from({ length: 12 }, (_, d) => ({
    id: `d${d}`, name: "A", hue: 1,
    items: Array.from({ length: 40 }, (_, i) => item(`i${i}`, `/jobs/${"x".repeat(1500)}`, { kind: "screenset", panes: [`/a/${"y".repeat(1500)}`] })),
  }));
  const r = parseDrawers(big);
  assert.equal(r.ok, false);
  assert.ok(JSON.stringify(big).length > LINK_CUBBY_JSON_MAX);
});

test("prefs parse leniently and default to the saucer", () => {
  assert.deepEqual(parseSaucerPrefs(null), { ui: "saucer", muted: false, use: {}, pins: [] });
  const p = parseSaucerPrefs({ ui: "cabinet", muted: true, use: { a: { n: 2, at: 5 }, "bad id!": { n: 1, at: 1 }, b: { n: -1, at: 1 } }, pins: ["a", "a", 3] });
  assert.equal(p.ui, "cabinet");
  assert.deepEqual(Object.keys(p.use), ["a"]);
  assert.deepEqual(p.pins, ["a"]);
});

test("frecency floats the most-used items; pins stay first; locked sink", () => {
  const items = [item("a", "/a"), item("b", "/b"), item("c", "/c"), item("d", "/d", { access: "no_access" })] as never[];
  let prefs = parseSaucerPrefs({});
  prefs = recordUse(recordUse(recordUse(prefs, "c", now), "c", now), "b", now);
  assert.deepEqual(orderBayItems(items, prefs, now).map((i: { id: string }) => i.id), ["c", "b", "a", "d"]);
  prefs = togglePin(prefs, "a");
  assert.deepEqual(orderBayItems(items, prefs, now).map((i: { id: string }) => i.id), ["a", "c", "b", "d"]);
  // old heavy use decays below fresh use
  const old = { ...parseSaucerPrefs({}), use: { a: { n: 10, at: now - 120 * 86_400_000 }, b: { n: 2, at: now } } };
  assert.deepEqual(orderBayItems(items.slice(0, 2), old, now).map((i: { id: string }) => i.id), ["b", "a"]);
});

test("current module's bay leads; paging wraps", () => {
  const bays = [
    { id: "x", name: "Jobs", hue: 1, items: [item("1", "/jobs/1")] },
    { id: "y", name: "Est", hue: 1, items: [item("2", "/estimates/1"), item("3", "/estimates/2")] },
  ] as never[];
  assert.deepEqual(orderBays(bays, "/estimates/7?tab=a").map((b: { id: string }) => b.id), ["y", "x"]);
  assert.deepEqual(orderBays(bays, "/chat").map((b: { id: string }) => b.id), ["x", "y"]);
  const pg = bayPage(Array.from({ length: 8 }, (_, i) => i), 1);
  assert.deepEqual(pg, { bays: [6, 7], page: 1, pages: 2 });
  assert.equal(bayPage([1, 2], -1).page, 0);
});

test("search ranks title prefix first and skips locked", () => {
  const bays = [{ id: "d", name: "A", hue: 1, items: [
    { ...item("a", "/x"), title: "Timesheets" },
    { ...item("b", "/y"), title: "My timesheets" },
    { ...item("c", "/z"), title: "Time locked", access: "no_access" },
  ] }] as never[];
  assert.deepEqual(searchSaved(bays, "time", parseSaucerPrefs({}), now).map((h) => h.item.id), ["a", "b"]);
  assert.deepEqual(searchSaved(bays, "  ", parseSaucerPrefs({}), now), []);
});

test("screen set restore: pins kept, extra Windows panes unavailable, rest opens", () => {
  const set = { ...item("s", "/windows?app=rockwell"), ...captureScreenSet("/windows?app=rockwell", ["/windows?app=excel", "/estimates/9"], [false, true]) } as never;
  const one = planScreenSet(set, 1)!;
  assert.deepEqual(one.panes, ["/estimates/9"]);
  assert.deepEqual(one.pins, [true]);
  assert.deepEqual(one.unavailable, ["/windows?app=excel"]);
  assert.match(one.href, /^\/windows\?app=rockwell&split=%2Festimates%2F9$/);
  const two = planScreenSet(set, 2)!;
  assert.deepEqual(two.panes, ["/windows?app=excel", "/estimates/9"]);
  assert.deepEqual(two.unavailable, []);
  assert.equal(planScreenSet(item("p", "/jobs") as never, 2), null);
});

test("save path keeps kind/panes/pins end to end, including redacted rows restored from the server", async () => {
  const { restoreRedacted } = await import("./link-cubby-targets-core.ts");
  const stored = parseDrawers([{ id: "d", name: "A", hue: 1, items: [item("s", "/windows", { kind: "screenset", panes: ["/estimates/9"], pins: [true] })] }]);
  assert.ok(stored.ok);
  if (!stored.ok) return;
  // client round trip: JSON out, JSON back in
  const again = parseDrawers(JSON.parse(JSON.stringify(stored.drawers)));
  assert.ok(again.ok);
  if (!again.ok) return;
  assert.deepEqual(again.drawers[0]!.items[0], stored.drawers[0]!.items[0]);
  // a locked row comes back from the client as redacted; the server restores the real typed item
  const fromClient = [{ id: "d", name: "A", hue: 1, items: [{ id: "s", title: "no access", url: "", type: "page", addedAt: 1, redacted: true }] }];
  const restored = parseDrawers(restoreRedacted(fromClient, stored.drawers));
  assert.ok(restored.ok);
  if (!restored.ok) return;
  assert.equal(restored.drawers[0]!.items[0]!.kind, "screenset");
  assert.deepEqual(restored.drawers[0]!.items[0]!.panes, ["/estimates/9"]);
  assert.deepEqual(restored.drawers[0]!.items[0]!.pins, [true]);
});

test("live split pins are captured from the split-view memory that matches the open panes", async () => {
  const { livePanePins } = await import("./link-cubby-saucer-core.ts");
  const other = JSON.stringify({ on: true, percent: 50, path: "/jobs", paths: ["/jobs"], widths: [50, 50], pins: [false, true] });
  const mine = JSON.stringify({ on: true, percent: 34, path: "/windows", paths: ["/windows", "/estimates/9"], widths: [34, 33, 33], pins: [true, false, true] });
  assert.deepEqual(livePanePins([other, mine], ["/windows", "/estimates/9"]), [false, true]);
  assert.deepEqual(livePanePins([null, "junk"], ["/a"]), [false]);
});

test("CROK-wide place search: only screens the person may open, then jobs; needs 2 letters", async () => {
  const { rankPlaces } = await import("./link-cubby-saucer-core.ts");
  const screens = [
    { label: "Timesheets", path: "/time" },
    { label: "Time approvals", path: "/time/approvals" },
    { label: "Payroll time", path: "/payroll" },
    { label: "Time tab", path: "/field", query: "tab=time" },
  ];
  const hits = rankPlaces("time", screens, (s) => s.path !== "/payroll", [{ id: 2207, label: "Timber yard job" }]);
  assert.deepEqual(hits.map((h) => h.url), ["/time", "/time/approvals", "/jobs/2207"]);
  assert.deepEqual(rankPlaces("t", screens, () => true, []), []);
});

test("file items open in their office app: doc id from the address, kind from the name", async () => {
  const { planFileOpen } = await import("./link-cubby-saucer-core.ts");
  const x = planFileOpen({ kind: "file", title: "Bid sheet.xlsx", url: "/files/open/42" })!;
  assert.deepEqual(x, { href: "/apps/spreadsheet", request: { kind: "cell", docId: "42", name: "Bid sheet.xlsx" } });
  assert.equal(planFileOpen({ kind: "file", title: "Scope.docx", url: "/me/files?file=abc-1" })!.href, "/apps/document");
  assert.equal(planFileOpen({ kind: "file", title: "Deck.pptx", url: "/files/7" })!.request!.kind, "slide");
  assert.deepEqual(planFileOpen({ kind: "file", title: "photo.png", url: "/files/9" }), { href: "/files/9", request: null });
  assert.equal(planFileOpen({ kind: "place", title: "A.xlsx", url: "/files/9" }), null);
});
