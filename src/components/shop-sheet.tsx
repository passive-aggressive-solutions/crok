import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import * as XLSX from "xlsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PrintButton } from "@/components/print-button";
import { readStored } from "@/lib/legacy-keys";
import { assertSpreadsheetZip, looksLikeZip } from "@/lib/spreadsheet-zip";

const STORE = "crok.apps.sheet.v2";
/** Read-only fallback; never written. */
const STORE_V1 = "boss.apps.sheet.v1";
const COLS = 26;
const START_ROWS = 60;
const MAX_ROWS = 200;
const UNDO_MAX = 30;
const COL_LETTERS = Array.from({ length: COLS }, (_, i) => String.fromCharCode(65 + i));

type Grid = string[][];
type Kind = "plain" | "usd" | "pct";
type Fmt = { bold?: boolean; kind?: Kind };
type FmtMap = Record<string, Fmt>;
type Sel = { r0: number; c0: number; r1: number; c1: number };
type Snap = { title: string; grid: Grid; fmt: FmtMap };

function emptyRow(): string[] {
  return Array.from({ length: COLS }, () => "");
}
function emptyGrid(rows = START_ROWS): Grid {
  return Array.from({ length: rows }, () => emptyRow());
}
function colName(i: number) {
  return COL_LETTERS[i] || String(i);
}
function cellKey(r: number, c: number) {
  return `${colName(c)}${r + 1}`;
}
function parseRef(token: string): { r: number; c: number } | null {
  const m = token.trim().toUpperCase().match(/^([A-Z])([1-9]\d{0,2})$/);
  if (!m) return null;
  const c = COL_LETTERS.indexOf(m[1]);
  const r = Number(m[2]) - 1;
  if (c < 0 || r < 0 || r >= MAX_ROWS) return null;
  return { r, c };
}
function asNumber(raw: string): number | null {
  const t = String(raw ?? "").trim();
  if (!t || t.startsWith("#")) return null;
  if (t.endsWith("%")) {
    const n = Number(t.slice(0, -1).replace(/[$,]/g, ""));
    return Number.isFinite(n) ? n / 100 : null;
  }
  const n = Number(t.replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : null;
}
function splitArgs(src: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  for (const ch of src) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.length) out.push(cur);
  return out;
}
function evalCell(grid: Grid, r: number, c: number, seen: Set<string>): string {
  const raw = grid[r]?.[c] ?? "";
  if (!raw.startsWith("=")) return raw;
  const key = cellKey(r, c);
  if (seen.has(key)) return "#REF";
  seen.add(key);
  try {
    return String(evalFormula(grid, raw.slice(1), seen));
  } catch {
    return "#ERR";
  }
}
function rangeValues(grid: Grid, a: string, b: string, seen: Set<string>): number[] {
  const start = parseRef(a);
  const end = parseRef(b);
  if (!start || !end) return [];
  const r0 = Math.min(start.r, end.r);
  const r1 = Math.max(start.r, end.r);
  const c0 = Math.min(start.c, end.c);
  const c1 = Math.max(start.c, end.c);
  const out: number[] = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const n = asNumber(evalCell(grid, r, c, seen));
      if (n !== null) out.push(n);
    }
  }
  return out;
}
function evalFormula(grid: Grid, expr: string, seen: Set<string>): number | string {
  const src = expr.trim();
  const fn = src.match(/^([A-Z]+)\((.*)\)$/i);
  if (fn) {
    const name = fn[1].toUpperCase();
    const args = splitArgs(fn[2]);
    if (name === "SUM" || name === "AVERAGE" || name === "MIN" || name === "MAX" || name === "COUNT") {
      const vals: number[] = [];
      for (const arg of args) {
        const range = arg.trim().match(/^([A-Z]\d+):([A-Z]\d+)$/i);
        if (range) vals.push(...rangeValues(grid, range[1], range[2], seen));
        else {
          const n = asNumber(String(evalFormula(grid, arg, seen)));
          if (n !== null) vals.push(n);
        }
      }
      if (name === "SUM") return vals.reduce((a, b) => a + b, 0);
      if (name === "AVERAGE") return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      if (name === "MIN") return vals.length ? Math.min(...vals) : 0;
      if (name === "MAX") return vals.length ? Math.max(...vals) : 0;
      if (name === "COUNT") return vals.length;
    }
    if (name === "ROUND") {
      const value = Number(evalFormula(grid, args[0] ?? "0", seen));
      const digits = Number(evalFormula(grid, args[1] ?? "0", seen));
      if (!Number.isFinite(value)) throw new Error("nan");
      const p = Number.isFinite(digits) ? digits : 0;
      const m = 10 ** p;
      return Math.round(value * m) / m;
    }
    if (name === "IF") {
      const cond = evalCondition(grid, (args[0] ?? "").trim(), seen);
      return cond ? evalFormula(grid, args[1] ?? "0", seen) : evalFormula(grid, args[2] ?? "0", seen);
    }
  }
  let expanded = src.replace(/[A-Z]\d+/gi, (token) => {
    const ref = parseRef(token);
    if (!ref) return token;
    const v = evalCell(grid, ref.r, ref.c, seen);
    const n = asNumber(v);
    return n === null ? "0" : String(n);
  });
  expanded = expanded.replace(/%/g, "/100");
  if (!/^[0-9.+\-*/() \t]+$/.test(expanded)) throw new Error("bad");
  const out = Function(`"use strict"; return (${expanded});`)();
  if (typeof out !== "number" || !Number.isFinite(out)) throw new Error("nan");
  return out;
}
function evalCondition(grid: Grid, raw: string, seen: Set<string>): boolean {
  const cmp = raw.match(/^(.*)(<=|>=|<>|!=|=|<|>)(.*)$/);
  if (cmp) {
    const left = evalFormula(grid, cmp[1], seen);
    const right = evalFormula(grid, cmp[3], seen);
    const ln = asNumber(String(left));
    const rn = asNumber(String(right));
    if (ln !== null && rn !== null) {
      if (cmp[2] === "=") return ln === rn;
      if (cmp[2] === "<>" || cmp[2] === "!=") return ln !== rn;
      if (cmp[2] === "<") return ln < rn;
      if (cmp[2] === ">") return ln > rn;
      if (cmp[2] === "<=") return ln <= rn;
      if (cmp[2] === ">=") return ln >= rn;
    }
    const ls = String(left);
    const rs = String(right);
    if (cmp[2] === "=") return ls === rs;
    if (cmp[2] === "<>" || cmp[2] === "!=") return ls !== rs;
    return false;
  }
  const v = evalFormula(grid, raw, seen);
  const n = asNumber(String(v));
  if (n !== null) return n !== 0;
  return String(v).trim() !== "" && String(v) !== "0";
}
function formatValue(computed: string, cellFmt?: Fmt): string {
  if (computed.startsWith("#")) return computed;
  const kind = cellFmt?.kind ?? "plain";
  const n = asNumber(computed);
  if (kind === "usd" && n !== null) {
    return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  }
  if (kind === "pct" && n !== null) {
    return `${(n * 100).toFixed(2).replace(/\.00$/, "")}%`;
  }
  return computed;
}
function padGrid(src: Grid | undefined): Grid {
  const next = emptyGrid(Math.max(START_ROWS, Math.min(MAX_ROWS, src?.length || START_ROWS)));
  if (!src) return next;
  for (let r = 0; r < Math.min(next.length, src.length); r++) {
    for (let c = 0; c < Math.min(COLS, src[r]?.length || 0); c++) {
      next[r][c] = String(src[r][c] ?? "");
    }
  }
  return next;
}
function stripTitle(name: string) {
  return name.replace(/\.(xlsx|xls|csv)$/i, "") || "Workbook";
}
function cloneGrid(g: Grid): Grid {
  return g.map((row) => row.slice());
}
function normSel(s: Sel): { r0: number; r1: number; c0: number; c1: number } {
  return {
    r0: Math.min(s.r0, s.r1),
    r1: Math.max(s.r0, s.r1),
    c0: Math.min(s.c0, s.c1),
    c1: Math.max(s.c0, s.c1),
  };
}
function inSel(s: Sel, r: number, c: number) {
  const n = normSel(s);
  return r >= n.r0 && r <= n.r1 && c >= n.c0 && c <= n.c1;
}
function selLabel(s: Sel) {
  const n = normSel(s);
  const a = cellKey(n.r0, n.c0);
  const b = cellKey(n.r1, n.c1);
  return a === b ? a : `${a}:${b}`;
}

export function ShopSheet() {
  const fileRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLInputElement>(null);
  const drag = useRef(false);
  const undo = useRef<Snap[]>([]);
  const [title, setTitle] = useState("Workbook");
  const [grid, setGrid] = useState<Grid>(() => emptyGrid());
  const [fmt, setFmt] = useState<FmtMap>({});
  const [active, setActive] = useState({ r: 0, c: 0 });
  const [sel, setSel] = useState<Sel>({ r0: 0, c0: 0, r1: 0, c1: 0 });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const raw = readStored(localStorage, STORE) || localStorage.getItem(STORE_V1);
      if (raw) {
        const parsed = JSON.parse(raw) as { title?: string; grid?: Grid; fmt?: FmtMap };
        if (parsed.title) setTitle(stripTitle(parsed.title));
        if (parsed.grid?.length) setGrid(padGrid(parsed.grid));
        if (parsed.fmt) setFmt(parsed.fmt);
      }
    } catch {
      /* ignore */
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!editing) setDraft(grid[active.r]?.[active.c] ?? "");
  }, [active, grid, editing]);

  useEffect(() => {
    if (editing) editRef.current?.focus();
  }, [editing, active]);

  useEffect(() => {
    function up() {
      drag.current = false;
    }
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  function persist(nextTitle = title, nextGrid = grid, nextFmt = fmt) {
    try {
      localStorage.setItem(STORE, JSON.stringify({ title: nextTitle, grid: nextGrid, fmt: nextFmt }));
    } catch {
      /* ignore */
    }
  }

  function pushUndo(nextTitle = title, nextGrid = grid, nextFmt = fmt) {
    undo.current.push({ title: nextTitle, grid: cloneGrid(nextGrid), fmt: { ...nextFmt } });
    if (undo.current.length > UNDO_MAX) undo.current.shift();
  }

  function applySnap(snap: Snap) {
    setTitle(snap.title);
    setGrid(snap.grid);
    setFmt(snap.fmt);
    persist(snap.title, snap.grid, snap.fmt);
  }

  function undoLast() {
    const snap = undo.current.pop();
    if (!snap) {
      setNote("Nothing to undo.");
      return;
    }
    applySnap(snap);
    setNote("Undo.");
  }

  function ensureRows(next: Grid, r: number): Grid {
    if (r < next.length - 5 || next.length >= MAX_ROWS) return next;
    const extra = Math.min(20, MAX_ROWS - next.length);
    return next.concat(Array.from({ length: extra }, () => emptyRow()));
  }

  function writeCell(r: number, c: number, value: string) {
    setGrid((prev) => {
      pushUndo(title, prev, fmt);
      let next = prev.map((row) => row.slice());
      if (!next[r]) next = ensureRows(next, r);
      if (!next[r]) return prev;
      next[r][c] = value;
      next = ensureRows(next, r);
      persist(title, next, fmt);
      return next;
    });
  }

  function writeBlock(r0: number, c0: number, block: string[][]) {
    setGrid((prev) => {
      pushUndo(title, prev, fmt);
      let next = prev.map((row) => row.slice());
      for (let i = 0; i < block.length; i++) {
        const r = r0 + i;
        if (r >= MAX_ROWS) break;
        if (!next[r]) next = ensureRows(next, r);
        if (!next[r]) continue;
        for (let j = 0; j < block[i].length; j++) {
          const c = c0 + j;
          if (c >= COLS) break;
          next[r][c] = block[i][j] ?? "";
        }
      }
      persist(title, next, fmt);
      return next;
    });
  }

  function commitDraft(move?: { r: number; c: number }) {
    writeCell(active.r, active.c, draft);
    setEditing(false);
    if (move) {
      const r = Math.max(0, Math.min((grid.length || START_ROWS) - 1, move.r));
      const c = Math.max(0, Math.min(COLS - 1, move.c));
      setActive({ r, c });
      setSel({ r0: r, c0: c, r1: r, c1: c });
    }
  }

  function cancelEdit() {
    setDraft(grid[active.r]?.[active.c] ?? "");
    setEditing(false);
  }

  function selectCell(r: number, c: number, edit = false, extend = false) {
    if (editing) commitDraft();
    if (extend) {
      setSel((cur) => ({ ...cur, r1: r, c1: c }));
      setActive({ r, c });
    } else {
      setActive({ r, c });
      setSel({ r0: r, c0: c, r1: r, c1: c });
    }
    setEditing(edit);
    if (edit) setDraft(grid[r]?.[c] ?? "");
  }

  function patchFmt(kind: "bold" | "usd" | "pct") {
    const n = normSel(sel);
    setFmt((prev) => {
      pushUndo(title, grid, prev);
      const next = { ...prev };
      for (let r = n.r0; r <= n.r1; r++) {
        for (let c = n.c0; c <= n.c1; c++) {
          const key = cellKey(r, c);
          const cur = { ...(next[key] ?? {}) };
          if (kind === "bold") cur.bold = !cur.bold;
          else cur.kind = cur.kind === kind ? "plain" : kind;
          next[key] = cur;
        }
      }
      persist(title, grid, next);
      return next;
    });
  }

  const display = useMemo(() => {
    return grid.map((row, r) =>
      row.map((cell, c) => {
        const computed = cell.startsWith("=") ? evalCell(grid, r, c, new Set()) : cell;
        return formatValue(computed, fmt[cellKey(r, c)]);
      }),
    );
  }, [grid, fmt]);

  function selectedTsv() {
    const n = normSel(sel);
    const lines: string[] = [];
    for (let r = n.r0; r <= n.r1; r++) {
      const cols: string[] = [];
      for (let c = n.c0; c <= n.c1; c++) cols.push(grid[r]?.[c] ?? "");
      lines.push(cols.join("\t"));
    }
    return lines.join("\n");
  }

  function parseTsv(text: string): string[][] {
    return text
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .filter((line, i, all) => !(i === all.length - 1 && line === ""))
      .map((line) => line.split("\t"));
  }

  async function copySel() {
    const text = selectedTsv();
    try {
      await navigator.clipboard.writeText(text);
      setNote(`Copied ${selLabel(sel)}`);
    } catch {
      setNote("Could not copy.");
    }
  }

  async function cutSel() {
    await copySel();
    clearSel();
  }

  function clearSel() {
    const n = normSel(sel);
    setGrid((prev) => {
      pushUndo(title, prev, fmt);
      const next = prev.map((row) => row.slice());
      for (let r = n.r0; r <= n.r1; r++) {
        if (!next[r]) continue;
        for (let c = n.c0; c <= n.c1; c++) next[r][c] = "";
      }
      persist(title, next, fmt);
      return next;
    });
    setDraft("");
  }

  async function pasteSel() {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setNote("Could not paste. Allow clipboard access.");
      return;
    }
    if (!text) return;
    const block = parseTsv(text);
    if (!block.length) return;
    writeBlock(active.r, active.c, block);
    const r1 = Math.min(grid.length - 1, active.r + block.length - 1);
    const c1 = Math.min(COLS - 1, active.c + Math.max(...block.map((row) => row.length)) - 1);
    setSel({ r0: active.r, c0: active.c, r1, c1 });
    setNote(`Pasted into ${cellKey(active.r, active.c)}`);
  }

  function download(kind: "xlsx" | "csv") {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet(grid.map((row) => row.slice()));
    XLSX.utils.book_append_sheet(book, sheet, "Sheet1");
    const safe = stripTitle(title || "workbook");
    XLSX.writeFile(book, `${safe}.${kind}`);
    setNote(`Saved ${safe}.${kind}`);
  }

  async function openFile(file: File) {
    const data = new Uint8Array(await file.arrayBuffer());
    const lower = file.name.toLowerCase();
    try {
      if (looksLikeZip(data) || /\.(xlsx|xlsm|ods)$/i.test(lower)) await assertSpreadsheetZip(data);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not open that file.");
      return;
    }
    const book = XLSX.read(data, { type: "array" });
    const first = book.Sheets[book.SheetNames[0]];
    const ref = first["!ref"] || "A1";
    const range = XLSX.utils.decode_range(ref);
    const rows = Math.max(START_ROWS, Math.min(MAX_ROWS, range.e.r + 6));
    const next = emptyGrid(rows);
    for (let r = 0; r <= Math.min(range.e.r, rows - 1); r++) {
      for (let c = 0; c <= Math.min(range.e.c, COLS - 1); c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = first[addr] as { f?: string; w?: string; v?: unknown } | undefined;
        if (!cell) continue;
        next[r][c] = cell.f ? `=${cell.f}` : cell.w != null ? String(cell.w) : cell.v != null ? String(cell.v) : "";
      }
    }
    pushUndo(title, grid, fmt);
    const nextTitle = stripTitle(file.name);
    setGrid(next);
    setTitle(nextTitle);
    setFmt({});
    persist(nextTitle, next, {});
    setNote(`Opened ${file.name}`);
  }

  function sortActiveCol() {
    const c = active.c;
    setGrid((prev) => {
      pushUndo(title, prev, fmt);
      const header = prev[0] ?? emptyRow();
      const body = prev.slice(1);
      const filled = body.filter((row) => String(row[c] || "").trim() !== "");
      const blank = body.filter((row) => String(row[c] || "").trim() === "");
      filled.sort((a, b) => String(a[c]).localeCompare(String(b[c]), undefined, { numeric: true }));
      const next = [header, ...filled, ...blank];
      while (next.length < prev.length) next.push(emptyRow());
      persist(title, next, fmt);
      return next;
    });
    setNote(`Sorted column ${colName(c)} under the header row.`);
  }

  function insertRow() {
    setGrid((prev) => {
      if (prev.length >= MAX_ROWS) return prev;
      pushUndo(title, prev, fmt);
      const next = prev.map((row) => row.slice());
      next.splice(active.r, 0, emptyRow());
      persist(title, next, fmt);
      return next;
    });
    setNote(`Inserted row ${active.r + 1}.`);
  }

  function deleteRow() {
    setGrid((prev) => {
      if (prev.length <= 1) return prev;
      pushUndo(title, prev, fmt);
      const next = prev.map((row) => row.slice());
      next.splice(active.r, 1);
      if (next.length < START_ROWS) next.push(emptyRow());
      persist(title, next, fmt);
      return next;
    });
    setActive((cur) => ({ r: Math.max(0, Math.min(cur.r, grid.length - 2)), c: cur.c }));
    setNote(`Deleted row ${active.r + 1}.`);
  }

  function insertCol() {
    const at = active.c;
    setGrid((prev) => {
      pushUndo(title, prev, fmt);
      const next = prev.map((row) => {
        const copy = row.slice();
        copy.splice(at, 0, "");
        return copy.slice(0, COLS);
      });
      persist(title, next, fmt);
      return next;
    });
    setNote(`Inserted column ${colName(at)}.`);
  }

  function deleteCol() {
    const at = active.c;
    setGrid((prev) => {
      pushUndo(title, prev, fmt);
      const next = prev.map((row) => {
        const copy = row.slice();
        copy.splice(at, 1);
        while (copy.length < COLS) copy.push("");
        return copy;
      });
      persist(title, next, fmt);
      return next;
    });
    setActive((cur) => ({ r: cur.r, c: Math.max(0, Math.min(COLS - 1, cur.c)) }));
    setNote(`Deleted column ${colName(at)}.`);
  }

  function addRows() {
    setGrid((prev) => {
      if (prev.length >= MAX_ROWS) return prev;
      const extra = Math.min(20, MAX_ROWS - prev.length);
      const next = prev.concat(Array.from({ length: extra }, () => emptyRow()));
      persist(title, next, fmt);
      return next;
    });
  }

  function onGridKey(e: KeyboardEvent<HTMLElement>) {
    const chord = e.ctrlKey || e.metaKey;
    if (chord && !editing && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      void copySel();
      return;
    }
    if (chord && !editing && (e.key === "x" || e.key === "X")) {
      e.preventDefault();
      void cutSel();
      return;
    }
    if (chord && !editing && (e.key === "v" || e.key === "V")) {
      e.preventDefault();
      void pasteSel();
      return;
    }
    if (chord && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      undoLast();
      return;
    }
    if (editing) {
      if (e.key === "Enter") {
        e.preventDefault();
        commitDraft({ r: active.r + (e.shiftKey ? -1 : 1), c: active.c });
      } else if (e.key === "Tab") {
        e.preventDefault();
        commitDraft({ r: active.r, c: active.c + (e.shiftKey ? -1 : 1) });
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelEdit();
      }
      return;
    }
    const move = (r: number, c: number, extend = false) => {
      e.preventDefault();
      const rr = Math.max(0, Math.min(grid.length - 1, r));
      const cc = Math.max(0, Math.min(COLS - 1, c));
      setActive({ r: rr, c: cc });
      setSel((cur) => (extend ? { ...cur, r1: rr, c1: cc } : { r0: rr, c0: cc, r1: rr, c1: cc }));
    };
    if (e.key === "ArrowUp") move(active.r - 1, active.c, e.shiftKey);
    else if (e.key === "ArrowDown") move(active.r + 1, active.c, e.shiftKey);
    else if (e.key === "ArrowLeft") move(active.r, active.c - 1, e.shiftKey);
    else if (e.key === "ArrowRight") move(active.r, active.c + 1, e.shiftKey);
    else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) move(active.r - 1, active.c);
      else move(active.r + 1, active.c);
    } else if (e.key === "Tab") {
      e.preventDefault();
      move(active.r, active.c + (e.shiftKey ? -1 : 1));
    } else if (e.key === "F2") {
      e.preventDefault();
      setEditing(true);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      clearSel();
    } else if (e.key.length === 1 && !chord && !e.altKey) {
      e.preventDefault();
      setDraft(e.key);
      setEditing(true);
      setSel({ r0: active.r, c0: active.c, r1: active.r, c1: active.c });
    }
  }

  const activeFmt = fmt[cellKey(active.r, active.c)] ?? {};

  if (!ready) return <p className="text-sm text-muted">Loading sheet…</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sheet-toolbar mb-2 flex flex-wrap items-center gap-2">
        <Input
          className="h-8 w-48 px-2 text-sm"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => persist(title, grid, fmt)}
          aria-label="Workbook title"
        />
        <span className="font-mono text-xs text-muted">{selLabel(sel)}</span>
        <Input
          className="h-8 min-w-[14rem] flex-1 px-2 font-mono text-sm"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (!editing) setEditing(true);
          }}
          onFocus={() => setEditing(true)}
          onBlur={() => {
            if (editing) commitDraft();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitDraft({ r: active.r + 1, c: active.c });
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelEdit();
            }
          }}
          aria-label="Formula bar"
        />
        <Button type="button" size="sm" variant={activeFmt.bold ? "secondary" : "ghost"} onClick={() => patchFmt("bold")}>
          B
        </Button>
        <Button type="button" size="sm" variant={activeFmt.kind === "usd" ? "secondary" : "ghost"} onClick={() => patchFmt("usd")}>
          $
        </Button>
        <Button type="button" size="sm" variant={activeFmt.kind === "pct" ? "secondary" : "ghost"} onClick={() => patchFmt("pct")}>
          %
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={insertRow}>
          Insert row
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={deleteRow}>
          Delete row
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={insertCol}>
          Insert col
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={deleteCol}>
          Delete col
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={sortActiveCol}>
          Sort
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={undoLast}>
          Undo
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
          Open
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => download("xlsx")}>
          Save Excel
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => download("csv")}>
          CSV
        </Button>
        <PrintButton />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            pushUndo(title, grid, fmt);
            const next = emptyGrid();
            setGrid(next);
            setFmt({});
            setTitle("Workbook");
            persist("Workbook", next, {});
            setNote("Cleared.");
          }}
        >
          New
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void openFile(file);
            e.target.value = "";
          }}
        />
      </div>
      {note ? <p className="mb-2 text-xs text-muted">{note}</p> : null}
      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-white" tabIndex={0} onKeyDown={onGridKey}>
        <table className="min-w-full border-collapse text-[12px]">
          <thead>
            <tr>
              <th className="sticky top-0 z-10 w-10 border-b border-r border-border bg-[#f4f1ea] px-1 py-1 text-muted" />
              {COL_LETTERS.map((letter) => (
                <th
                  key={letter}
                  className="sticky top-0 z-10 min-w-[5.5rem] border-b border-r border-border bg-[#f4f1ea] px-1 py-1 text-center text-[11px] font-medium text-muted"
                >
                  {letter}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, r) => (
              <tr key={r}>
                <th className="sticky left-0 z-[1] w-10 border-b border-r border-border bg-[#f4f1ea] px-1 py-0.5 text-right text-[11px] font-medium text-muted">
                  {r + 1}
                </th>
                {row.map((_, c) => {
                  const on = active.r === r && active.c === c;
                  const picked = inSel(sel, r, c);
                  const cellFmt = fmt[cellKey(r, c)];
                  const style: CSSProperties = {
                    fontWeight: cellFmt?.bold ? 700 : 400,
                    textAlign: cellFmt?.kind === "usd" || cellFmt?.kind === "pct" ? "right" : "left",
                  };
                  return (
                    <td
                      key={c}
                      style={style}
                      className={`h-7 min-w-[5.5rem] cursor-cell border-b border-r border-border px-1 align-middle ${
                        on ? "outline outline-2 outline-offset-[-2px] outline-fg" : ""
                      } ${picked && !on ? "bg-[#efe8d8]" : ""}`}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        drag.current = true;
                        selectCell(r, c, false, e.shiftKey);
                      }}
                      onMouseEnter={() => {
                        if (!drag.current) return;
                        setActive({ r, c });
                        setSel((cur) => ({ ...cur, r1: r, c1: c }));
                      }}
                      onDoubleClick={() => selectCell(r, c, true)}
                    >
                      {on && editing ? (
                        <input
                          ref={editRef}
                          className="h-6 w-full bg-transparent font-mono text-[12px] outline-none"
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          onBlur={() => commitDraft()}
                        />
                      ) : (
                        display[r]?.[c] ?? ""
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px] text-muted">
        <p>
          {selLabel(sel)} · {grid.length} rows · Shift+arrows or drag to select · Ctrl+C / V / X · Ctrl+Z undo
        </p>
        {grid.length < MAX_ROWS ? (
          <button type="button" className="text-xs text-muted hover:text-fg" onClick={addRows}>
            Add 20 rows
          </button>
        ) : null}
      </div>
    </div>
  );
}
