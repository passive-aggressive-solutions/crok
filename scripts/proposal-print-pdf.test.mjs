/**
 * A synthetic proposal (15 sections, 40 lines, one description taller than a
 * Letter sheet) prints without a run of blank pages. Engineering and shop
 * hours stay off the page. Needs Chrome. pdftotext checks each PDF page.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { pageSlices } from "../src/lib/proposal-pages-core.ts";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const SECTIONS = 15;
const LINES = 40;
const HOUR_SENTINEL = "EN-HOURS-17.25";
const SHOP_SENTINEL = "SH-HOURS-8.50";
const CHROME = [process.env.CHROME_PATH, "/opt/google/chrome/chrome", "/usr/bin/google-chrome"].find((path) => path && existsSync(path)) ?? "";

function proposalCss() {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const start = css.indexOf(".proposal-sheet {");
  const end = css.indexOf("/* Phones:", start);
  assert.ok(start > 0 && end > start);
  return css.slice(start, end);
}

function longDescription() {
  return Array.from({ length: 90 }, (_, i) => `LONG-ROW-SYN sentence ${i + 1} stays on the schedule and keeps wrapping.`).join(" ");
}

function proposalHtml() {
  const sections = [];
  for (let s = 1; s <= SECTIONS; s++) {
    const name = `Section SYN-${String(s).padStart(2, "0")}`;
    const rows = [];
    for (let n = 1; n <= LINES; n++) {
      const id = `${String(s).padStart(2, "0")}-${String(n).padStart(2, "0")}`;
      const description = s === 5 && n === 1
        ? `${longDescription()} Task SYN-TASK set the panel.`
        : `Line SYN-${id}. Pull and label the synthetic feeder.`;
      const amount = (n * 2000).toLocaleString("en-US");
      rows.push(`<tr class="pp-line"><td class="pn">PN-${id}</td><td></td><td class="num">${n}</td><td class="unit">EA</td><td class="num">$2,000.00</td><td class="num">$${amount}.00</td></tr><tr class="pp-line-note"><td colspan="6">${description}</td></tr>`);
    }
    const head = rows.slice(0, 3).join("");
    const rest = rows.slice(3).join("");
    sections.push(`<tbody class="pp-grp-head"><tr class="pp-grp-row"><th colspan="6">${name}<span class="pp-grp-count">${LINES} lines</span></th></tr>${head}<tr class="pp-grp-total"><td colspan="5">${name} subtotal</td><td class="num">$80,000.00</td></tr></tbody>`);
    if (rest) sections.push(`<tbody class="pp-grp-rest">${rest}</tbody>`);
  }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  :root { --font-sans: "IBM Plex Sans", ui-sans-serif, sans-serif; --font-display: "IBM Plex Sans", ui-sans-serif, sans-serif; --pp-ink: #16191d; --pp-accent: #1f3a5f; }
  html, body { margin: 0; background: #fff; }
  ${proposalCss()}
</style>
</head>
<body>
<div class="proposal-sheet">
  <div class="pp-preview">
    <div class="pp-measure">
      <article class="proposal-page pp" data-runfoot="Synthetic Electric · Proposal SYN-2026-014">
        <header class="pp-letterhead">
          <div class="pp-brand"><p class="pp-wordmark">Synthetic Electric</p><p class="pp-contact">100 Fixture Lane</p></div>
          <div class="pp-docmark"><p class="pp-doctype">Proposal</p><p>SYN-2026-014</p></div>
        </header>
        <section class="pp-titleblock">
          <div class="pp-tb-cell"><p class="pp-label">Prepared for</p><p class="pp-client-name">Synthetic Mills</p></div>
          <div class="pp-tb-cell"><p class="pp-label">Project</p><p class="pp-project">Fixture plant</p></div>
        </section>
        <section class="pp-scope"><h2 class="pp-h">Scope of work</h2><p class="pp-prose">Synthetic scope only. No customer text.</p></section>
        <section class="pp-schedule">
          <h2 class="pp-h">Schedule of values</h2>
          <table class="pp-table">
            <colgroup><col class="col-pn"><col class="col-desc"><col class="col-qty"><col class="col-unit"><col class="col-money"><col class="col-money"></colgroup>
            <thead><tr><th>Part</th><th>Description</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit price</th><th class="num">Amount</th></tr></thead>
            ${sections.join("")}
          </table>
        </section>
        <section class="pp-notes"><h2 class="pp-h">Notes &amp; clarifications</h2><p class="pp-prose">SYN-NOTES pull boxes stay accessible.</p></section>
        <section class="pp-close">
          <div class="pp-summary">
            <div><h2 class="pp-h">Summary</h2><p>SYN-SUMMARY lists every section.</p></div>
            <table class="pp-totals"><tbody><tr class="grand"><th>Proposal total</th><td>$1,200,000.00</td></tr></tbody></table>
          </div>
        </section>
        <div class="pp-accept"><section class="pp-terms"><h2 class="pp-h">Terms &amp; conditions</h2><pre>SYN-TERMS synthetic terms for this fixture.</pre></section></div>
      </article>
    </div>
    <div class="pp-sheets"></div>
  </div>
</div>
</body>
</html>`;
}

function measureAtoms() {
  const pageH = (11 - 0.32 - 0.6) * 96;
  function textLineTops(cell, base) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const found = [];
    let node = walker.nextNode();
    while (node) {
      if (node.textContent && node.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (!(rect.height > 0) || !(rect.width > 0)) continue;
          found.push(rect.top - base);
        }
      }
      node = walker.nextNode();
    }
    found.sort((a, b) => a - b);
    const lines = [];
    for (const y of found) {
      if (!lines.length || y - lines[lines.length - 1] > 1) lines.push(y);
    }
    return lines;
  }
  const article = document.querySelector(".proposal-page");
  const padTop = Number.parseFloat(getComputedStyle(article).paddingTop) || 0;
  const base = article.getBoundingClientRect().top + padTop;
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top - base, bottom: r.bottom - base };
  };
  const out = [];
  for (const child of Array.from(article.children)) {
    if (child.classList.contains("pp-schedule")) {
      const h = child.querySelector(":scope > .pp-h");
      if (h) out.push({ ...box(h), glueNext: true });
      const head = child.querySelector("thead");
      const headH = head ? head.getBoundingClientRect().height : 0;
      if (head) out.push({ ...box(head), glueNext: true });
      for (const tb of Array.from(child.querySelectorAll("tbody"))) {
        const rows = Array.from(tb.rows);
        for (let i = 0; i < rows.length; i += 1) {
          const tr = rows[i];
          const next = rows[i + 1];
          const row = box(tr);
          const nextBox = next ? box(next) : null;
          const withNext = nextBox ? nextBox.bottom - row.top : 0;
          const note = tr.classList.contains("pp-line-note");
          const noteCell = note ? tr.querySelector("td") : null;
          const lines = noteCell ? textLineTops(noteCell, base) : [];
          let span = withNext;
          if (tr.classList.contains("pp-grp-row") && next && next.classList.contains("pp-line")) {
            const follow = rows[i + 2];
            if (follow && follow.classList.contains("pp-line-note")) span = box(follow).bottom - row.top;
          }
          const room = pageH - headH;
          const glueHead = tr.classList.contains("pp-grp-row") && span > 0 && span <= room;
          const glueLine = tr.classList.contains("pp-line") && next && next.classList.contains("pp-line-note") && withNext > 0 && withNext <= room;
          const atom = { ...row, repeatHeader: headH };
          if (glueHead || glueLine) atom.glueNext = true;
          const textH = lines.length ? row.bottom - lines[0] : 0;
          if (lines.length > 1) {
            atom.splittable = true;
            atom.lineTops = lines;
            atom.lineOrigin = lines[0];
            atom.lineHeight = lines[1] - lines[0];
          }
          out.push(atom);
        }
      }
      continue;
    }
    out.push(box(child));
  }
  return out;
}

test("part type is larger and darker than its description, and each title pillar matches the proposal mark", async (t) => {
  if (!CHROME) {
    t.skip("system Chrome is not installed");
    return;
  }
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  :root { --font-sans: "IBM Plex Sans", ui-sans-serif, sans-serif; --font-display: "IBM Plex Sans", ui-sans-serif, sans-serif; }
  html, body { margin: 0; background: #fff; }
  ${proposalCss()}
</style></head>
<body>
<article class="proposal-page pp">
  <div class="pp-docmark"><p class="pp-doctype">Proposal</p></div>
  <section class="pp-titleblock">
    <div class="pp-tb-cell"><p class="pp-label">Prepared for</p><p class="pp-client-name">Synthetic Mills</p></div>
    <div class="pp-tb-cell"><p class="pp-label">Project</p><p class="pp-project">Fixture plant</p></div>
  </section>
  <table class="pp-table">
    <colgroup><col class="col-pn"><col class="col-desc"><col class="col-qty"><col class="col-unit"><col class="col-money"><col class="col-money"></colgroup>
    <tbody class="pp-item">
      <tr class="pp-line"><td class="pn">PART-123</td><td></td><td class="num">2</td><td class="unit">EA</td><td class="num">$10.00</td><td class="num">$20.00</td></tr>
      <tr class="pp-line-note"><td colspan="6">Panel layout<div class="pp-note"><p>Keep the feeder labeled.</p></div></td></tr>
    </tbody>
  </table>
</article>
</body></html>`;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(html, { waitUntil: "load" });
    const styles = await page.evaluate(() => {
      const read = (sel) => getComputedStyle(document.querySelector(sel));
      const part = read("td.pn");
      const note = read("tr.pp-line-note > td");
      const inner = read("tr.pp-line-note .pp-note");
      const block = read(".pp-titleblock");
      const mark = read(".pp-docmark");
      const cells = Array.from(document.querySelectorAll(".pp-tb-cell"), (el) => {
        const cell = getComputedStyle(el);
        const bar = getComputedStyle(el, "::before");
        return {
          pad: parseFloat(cell.paddingLeft),
          border: cell.borderLeftWidth,
          shadow: cell.boxShadow,
          width: parseFloat(bar.width),
          radius: parseFloat(bar.borderTopLeftRadius),
          color: bar.backgroundColor,
          image: bar.backgroundImage,
          barShadow: bar.boxShadow,
          height: el.getBoundingClientRect().height,
          barHeight: parseFloat(bar.height),
        };
      });
      return {
        partSize: parseFloat(part.fontSize),
        noteSize: parseFloat(note.fontSize),
        innerSize: parseFloat(inner.fontSize),
        partColor: part.color,
        noteColor: note.color,
        innerColor: inner.color,
        blockBorder: block.borderTopWidth,
        blockSide: block.borderLeftWidth,
        markColor: mark.borderLeftColor,
        markWidth: parseFloat(mark.borderLeftWidth),
        cells,
        itemBreak: read("tbody.pp-item").breakInside,
        labels: document.querySelector(".pp-titleblock").textContent,
      };
    });
    assert.ok(styles.partSize > styles.noteSize, `${styles.partSize} should be larger than ${styles.noteSize}`);
    assert.equal(styles.innerSize, styles.noteSize);
    assert.equal(styles.partColor, "rgb(22, 25, 29)");
    assert.equal(styles.noteColor, "rgb(74, 80, 88)");
    assert.equal(styles.innerColor, "rgb(74, 80, 88)");
    assert.equal(styles.blockBorder, "0px");
    assert.equal(styles.blockSide, "0px");
    assert.equal(styles.cells.length, 2);
    for (const cell of styles.cells) {
      assert.equal(cell.border, "0px");
      assert.equal(cell.shadow, "none");
      assert.equal(cell.width, styles.markWidth);
      assert.equal(cell.color, styles.markColor);
      assert.equal(cell.image, "none");
      assert.equal(cell.barShadow, "none");
      assert.ok(cell.radius >= 2, `radius ${cell.radius}`);
      assert.ok(Math.abs(cell.barHeight - cell.height) <= 1, `pillar ${cell.barHeight} block ${cell.height}`);
      assert.ok(cell.pad >= 16, `padding ${cell.pad}`);
    }
    assert.equal(styles.itemBreak, "avoid");
    assert.match(styles.labels, /Prepared for/);
    assert.match(styles.labels, /Project/);
    assert.match(styles.labels, /Synthetic Mills/);
  } finally {
    await browser.close();
  }
});

test("proposal source does not print engineering or shop hours", () => {
  const doc = readFileSync(new URL("../src/components/proposal-doc.tsx", import.meta.url), "utf8");
  const row = doc.slice(doc.indexOf("function LineRow"), doc.indexOf("function TotalsRow"));
  assert.equal(row.includes("engHours"), false);
  assert.equal(row.includes("shopHours"), false);
  assert.match(row, /pp-line-note/);
  assert.match(row, /colSpan=\{columns\.length\}/);
  assert.match(row, /if \(col === "description"\) return <td key=\{col\} \/>/);
  assert.equal(row.includes(HOUR_SENTINEL), false);
  assert.equal(row.includes(SHOP_SENTINEL), false);
});

test("a large synthetic proposal has no blank PDF pages", async (t) => {
  if (!CHROME) {
    t.skip("system Chrome is not installed");
    return;
  }
  let pdftotext = true;
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
  } catch (err) {
    if (err && err.code === "ENOENT") pdftotext = false;
    else throw err;
  }
  if (!pdftotext) {
    t.skip("pdftotext is not installed");
    return;
  }
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
    await page.setContent(proposalHtml(), { waitUntil: "load" });
    const atoms = await page.evaluate(measureAtoms);
    const pageH = (11 - 0.32 - 0.6) * 96;
    const slices = pageSlices(atoms, pageH);
    assert.equal(slices.length, 37, `pages ${slices.length}`);
    const end = atoms.at(-1)?.bottom ?? 0;
    for (const slice of slices) {
      const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : end;
      assert.ok(stop > slice.contentStart);
    }
    const wire = slices.map((slice) => ({
      pageStart: slice.pageStart,
      contentStart: slice.contentStart,
      contentEnd: Number.isFinite(slice.contentEnd) ? slice.contentEnd : null,
      repeatHeader: slice.repeatHeader,
    }));
    await page.evaluate(({ wire, pageH }) => {
      const source = document.querySelector(".proposal-page");
      const sheets = document.querySelector(".pp-sheets");
      for (let i = 0; i < wire.length; i++) {
        const slice = wire[i];
        const article = document.createElement("article");
        article.className = "pp-sheet";
        article.dataset.testid = "proposal-sheet";
        const pad = document.createElement("div");
        pad.className = "pp-sheet-pad";
        pad.style.padding = "0.32in 0.6in 0.6in";
        const win = document.createElement("div");
        win.className = "pp-sheet-window";
        win.style.height = `${pageH}px`;
        const host = document.createElement("div");
        host.className = "pp-sheet-host";
        const head = slice.repeatHeader > 0 ? slice.repeatHeader : 0;
        const origin = slice.contentStart;
        host.style.marginTop = `${head}px`;
        if (slice.contentEnd != null) host.style.height = `${Math.max(0, slice.contentEnd - origin)}px`;
        const clone = source.cloneNode(true);
        clone.style.padding = "0";
        clone.style.margin = "0";
        clone.style.maxWidth = "none";
        clone.style.width = "100%";
        clone.style.boxShadow = "none";
        clone.style.transform = `translateY(-${origin}px)`;
        host.appendChild(clone);
        win.appendChild(host);
        if (slice.repeatHeader > 0) {
          const overlay = document.createElement("div");
          overlay.className = "pp pp-sheet-repeat";
          overlay.style.height = `${slice.repeatHeader}px`;
          const table = clone.querySelector(".pp-schedule table");
          const thead = table && table.querySelector("thead");
          if (table && thead) {
            const wrap = document.createElement("table");
            wrap.className = "pp-table";
            const cols = table.querySelector("colgroup");
            if (cols) wrap.appendChild(cols.cloneNode(true));
            wrap.appendChild(thead.cloneNode(true));
            overlay.appendChild(wrap);
          }
          win.appendChild(overlay);
        }
        pad.appendChild(win);
        article.appendChild(pad);
        const num = document.createElement("p");
        num.className = "pp-sheet-page";
        num.textContent = `Page ${i + 1} of ${wire.length}`;
        article.appendChild(num);
        sheets.appendChild(article);
      }
    }, { wire, pageH });
    const dir = existsSync("/opt/cursor/artifacts") ? "/opt/cursor/artifacts" : tmpdir();
    mkdirSync(dir, { recursive: true });
    const pdfPath = join(dir, "proposal-synthetic.pdf");
    await page.pdf({ path: pdfPath, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" });
    const pages = Number(/Pages:\s+(\d+)/.exec(info)?.[1] || 0);
    assert.equal(pages, slices.length);
    const texts = [];
    let widePage = 1;
    for (let n = 1; n <= pages; n++) {
      const text = execFileSync("pdftotext", ["-f", String(n), "-l", String(n), "-layout", pdfPath, "-"], { encoding: "utf8" });
      texts.push(text);
      if (text.includes("LONG-ROW-SYN")) widePage = n;
      const body = text.replace(/Page \d+ of \d+/g, "").replace(/\s+/g, " ").trim();
      assert.ok(body.length > 12, `blank PDF page ${n}: ${JSON.stringify(text.slice(0, 80))}`);
      assert.equal(text.includes(HOUR_SENTINEL), false, `page ${n}`);
      assert.equal(text.includes(SHOP_SENTINEL), false, `page ${n}`);
      assert.equal(text.includes("Eng hours"), false, `page ${n}`);
      assert.equal(text.includes("Shop hours"), false, `page ${n}`);
    }
    assert.ok(texts.some((text) => text.includes("LONG-ROW-SYN")));
    assert.ok(texts.some((text) => text.includes("SYN-NOTES")));
    assert.ok(texts.some((text) => text.includes("Proposal total")));
    assert.ok(texts.some((text) => text.includes("SYN-TERMS")));
    const shots = [1, widePage, Math.ceil(pages / 2), pages];
    for (const n of [...new Set(shots)]) {
      execFileSync("pdftoppm", ["-f", String(n), "-l", String(n), "-png", "-r", "110", pdfPath, join(dir, `proposal-synthetic-p${n}`)]);
    }
    execFileSync("pdftoppm", ["-f", String(widePage), "-l", String(widePage), "-png", "-r", "120", pdfPath, join(dir, "proposal-wide-note")]);
    writeFileSync(join(dir, "proposal-synthetic-pages.txt"), `${pages}\n`);
  } finally {
    await browser.close();
  }
});

test("a three-page description continues on whole lines above the badges", async (t) => {
  if (!CHROME) {
    t.skip("system Chrome is not installed");
    return;
  }
  let pdftotext = true;
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
  } catch (err) {
    if (err && err.code === "ENOENT") pdftotext = false;
    else throw err;
  }
  if (!pdftotext) {
    t.skip("pdftotext is not installed");
    return;
  }
  const count = 300;
  const tokens = Array.from({ length: count }, (_, i) => `SYNWORD${String(i + 1).padStart(3, "0")}`);
  const description = tokens
    .map((token) => `${token} the synthetic description keeps wrapping across the schedule column until the page ends.`)
    .join(" ");
  const badge = (label, fill) =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="22" fill="${fill}"/><text x="24" y="28" text-anchor="middle" font-size="10" fill="white">${label}</text></svg>`)}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    :root { --font-sans: sans-serif; --font-display: sans-serif; --pp-ink: #16191d; --pp-accent: #1f3a5f; }
    html, body { margin: 0; background: #fff; }
    ${proposalCss()}
  </style></head><body>
  <div class="proposal-sheet"><div class="pp-preview"><div class="pp-measure">
    <article class="proposal-page pp pp-has-footer">
      <section class="pp-schedule">
        <h2 class="pp-h">Schedule of values</h2>
        <table class="pp-table">
          <colgroup><col class="col-pn"><col class="col-desc"><col class="col-qty"><col class="col-unit"><col class="col-money"><col class="col-money"></colgroup>
          <thead><tr><th>Part</th><th>Description</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit price</th><th class="num">Amount</th></tr></thead>
          <tbody>
            <tr class="pp-line"><td class="pn">PN-SHORT</td><td></td><td class="num">1</td><td class="unit">EA</td><td class="num">$2.00</td><td class="num">$2.00</td></tr>
            <tr class="pp-line-note"><td colspan="6">Short note SYN-SHORT stays on its own full-width row.</td></tr>
            <tr class="pp-line"><td class="pn">PN-LONG</td><td></td><td class="num">1</td><td class="unit">EA</td><td class="num">$2.00</td><td class="num">$2.00</td></tr>
            <tr class="pp-line-note"><td colspan="6">${description}</td></tr>
          </tbody>
        </table>
      </section>
      <section class="proposal-accred proposal-accred-footer">
        <img class="proposal-accred-logo" alt="ISO 9001" src="${badge("9001", "#1f4b99")}">
        <img class="proposal-accred-logo" alt="ISO 14001" src="${badge("14001", "#2e7d32")}">
      </section>
    </article>
  </div><div class="pp-sheets"></div></div></div></body></html>`;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
    await page.setContent(html, { waitUntil: "load" });
    const built = await page.evaluate(() => {
      const pageH = (11 - 0.32 - 0.75) * 96 - 76;
      const article = document.querySelector(".proposal-page");
      const padTop = Number.parseFloat(getComputedStyle(article).paddingTop) || 0;
      const base = article.getBoundingClientRect().top + padTop;
      const notes = Array.from(article.querySelectorAll("tr.pp-line-note"));
      const tr = notes[notes.length - 1];
      const cell = tr.querySelector("td");
      const row = tr.getBoundingClientRect();
      const table = article.querySelector("table.pp-table").getBoundingClientRect();
      const widths = notes.map((note) => {
        const box = note.querySelector("td").getBoundingClientRect();
        return Math.abs(box.width - table.width);
      });
      const inline = Array.from(article.querySelectorAll("tr.pp-line td:nth-child(2)")).map((td) => td.textContent.trim());
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const range = document.createRange();
      range.selectNodeContents(node);
      const tops = [];
      for (const rect of range.getClientRects()) {
        if (rect.height > 0 && rect.width > 0 && (!tops.length || rect.top - tops[tops.length - 1] > 1)) tops.push(rect.top - base);
      }
      const head = article.querySelector("thead").getBoundingClientRect().height;
      const atom = {
        top: row.top - base,
        bottom: row.bottom - base,
        splittable: true,
        lineHeight: tops[1] - tops[0],
        lineOrigin: tops[0],
        lineTops: tops,
        repeatHeader: head,
      };
      return { pageH, atom, head, widths, inline, lineCount: tops.length };
    });
    assert.ok(built.widths.every((gap) => gap <= 2), `note narrower than the table ${built.widths.join(",")}`);
    assert.deepEqual(built.inline, ["", ""]);
    const slices = pageSlices([built.atom], built.pageH);
    assert.ok(slices.length >= 3, `description pages ${slices.length}`);
    const wire = slices.map((slice) => ({
      pageStart: slice.pageStart,
      contentStart: slice.contentStart,
      contentEnd: Number.isFinite(slice.contentEnd) ? slice.contentEnd : null,
      repeatHeader: slice.repeatHeader,
    }));
    const geometry = await page.evaluate(({ wire, pageH }) => {
      const source = document.querySelector(".proposal-page");
      const sheets = document.querySelector(".pp-sheets");
      const problems = [];
      for (let i = 0; i < wire.length; i += 1) {
        const slice = wire[i];
        const article = document.createElement("article");
        article.className = "pp-sheet";
        const pad = document.createElement("div");
        pad.className = "pp-sheet-pad";
        pad.style.padding = "0.32in 0.6in 0.75in";
        const win = document.createElement("div");
        win.className = "pp-sheet-window";
        win.style.height = `${pageH}px`;
        const host = document.createElement("div");
        host.className = "pp-sheet-host";
        const head = slice.repeatHeader > 0 ? slice.repeatHeader : 0;
        const origin = slice.contentStart;
        host.style.marginTop = `${head}px`;
        if (slice.contentEnd != null) host.style.height = `${Math.max(0, slice.contentEnd - origin)}px`;
        const clone = source.cloneNode(true);
        clone.style.padding = "0";
        clone.style.margin = "0";
        clone.style.width = "100%";
        clone.style.transform = `translateY(-${origin}px)`;
        clone.querySelectorAll(".proposal-accred-footer").forEach((node) => node.remove());
        host.appendChild(clone);
        win.appendChild(host);
        if (slice.repeatHeader > 0) {
          const overlay = document.createElement("div");
          overlay.className = "pp pp-sheet-repeat";
          overlay.style.height = `${slice.repeatHeader}px`;
          const table = clone.querySelector("table");
          const thead = table.querySelector("thead");
          const wrap = document.createElement("table");
          wrap.className = "pp-table";
          const cols = table.querySelector("colgroup");
          if (cols) wrap.appendChild(cols.cloneNode(true));
          wrap.appendChild(thead.cloneNode(true));
          overlay.appendChild(wrap);
          win.appendChild(overlay);
        }
        pad.appendChild(win);
        const foot = document.createElement("div");
        foot.className = "pp-sheet-foot";
        const marks = source.querySelector(".proposal-accred-footer");
        if (marks) foot.appendChild(marks.cloneNode(true));
        pad.appendChild(foot);
        article.appendChild(pad);
        sheets.appendChild(article);
      }
      for (const sheet of sheets.querySelectorAll(".pp-sheet")) {
        const win = sheet.querySelector(".pp-sheet-window").getBoundingClientRect();
        const hostBox = sheet.querySelector(".pp-sheet-host").getBoundingClientRect();
        const foot = sheet.querySelector(".pp-sheet-foot").getBoundingClientRect();
        const badge = sheet.querySelector(".proposal-accred-logo").getBoundingClientRect();
        const overlay = sheet.querySelector(".pp-sheet-repeat");
        const headerBottom = overlay && overlay.getBoundingClientRect().height > 2 ? overlay.getBoundingClientRect().bottom : hostBox.top;
        const table = sheet.querySelector(".pp-sheet-host table.pp-table");
        if (!(badge.height >= 46 && badge.height <= 50)) problems.push(`badge height ${badge.height}`);
        if (!(badge.width >= 46 && badge.width <= 100)) problems.push(`badge width ${badge.width}`);
        if (!(foot.top + 1 >= win.bottom)) problems.push("footer overlaps the text window");
        if (!(badge.top >= win.bottom + 4)) problems.push("badges sit on the text");
        if (table) {
          for (const note of sheet.querySelectorAll(".pp-sheet-host tr.pp-line-note td")) {
            const box = note.getBoundingClientRect();
            if (box.bottom <= win.top + 1 || box.top >= win.bottom - 1) continue;
            if (Math.abs(box.width - table.getBoundingClientRect().width) > 2) problems.push("a note is narrower than the table");
          }
        }
        const cell = sheet.querySelector(".pp-sheet-host tr.pp-line-note:last-child td");
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        const node = walker.nextNode();
        const range = document.createRange();
        range.selectNodeContents(node);
        const bandTop = Math.max(hostBox.top, headerBottom);
        const bandBottom = Math.min(hostBox.bottom, win.bottom);
        for (const rect of range.getClientRects()) {
          if (!(rect.height > 0)) continue;
          const inside = Math.min(rect.bottom, bandBottom) - Math.max(rect.top, bandTop);
          // Layout rects ignore the clip. A line that only grazes the slice, or sits
          // under the repeated header, is not readable text on this page.
          if (inside < 2) continue;
          if (rect.top < bandTop - 1.5) problems.push("a text line starts under the table header");
          if (rect.bottom > bandBottom + 1.5) problems.push("a text line is clipped by the page");
          if (rect.bottom > badge.top - 2) problems.push("a text line runs into the badges");
        }
      }
      return problems;
    }, { wire, pageH: built.pageH });
    assert.deepEqual(geometry, []);
    const dir = existsSync("/opt/cursor/artifacts") ? "/opt/cursor/artifacts" : tmpdir();
    mkdirSync(dir, { recursive: true });
    const pdfPath = join(dir, "proposal-line-split.pdf");
    await page.pdf({ path: pdfPath, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" });
    const pages = Number(/Pages:\s+(\d+)/.exec(info)?.[1] || 0);
    assert.equal(pages, slices.length);
    const seen = [];
    for (let n = 1; n <= pages; n += 1) {
      const text = execFileSync("pdftotext", ["-f", String(n), "-l", String(n), pdfPath, "-"], { encoding: "utf8" });
      seen.push(...(text.match(/SYNWORD\d+/g) ?? []));
    }
    assert.deepEqual(seen, tokens);
    const shown = [1, 2, Math.min(3, pages)].filter((n, i, all) => n >= 1 && n <= pages && all.indexOf(n) === i);
    for (const n of shown) {
      execFileSync("pdftoppm", ["-f", String(n), "-l", String(n), "-png", "-r", "120", pdfPath, join(dir, `proposal-split-p${n}`)]);
    }
  } finally {
    await browser.close();
  }
});

test("a stress proposal does not slice a heading or a part row", async (t) => {
  if (!CHROME) {
    t.skip("system Chrome is not installed");
    return;
  }
  let pdftotext = true;
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
  } catch (err) {
    if (err && err.code === "ENOENT") pdftotext = false;
    else throw err;
  }
  if (!pdftotext) {
    t.skip("pdftotext is not installed");
    return;
  }
  const guides = readFileSync(new URL("../src/components/proposal-page-guides.tsx", import.meta.url), "utf8");
  const start = guides.indexOf("function pushSectionHeading");
  const end = guides.indexOf("/**\n * A terms section taller than a sheet");
  const js = ts.transpileModule(guides.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const longLead = Array.from({ length: 14 }, (_, i) => `Lead SYN sentence ${i + 1} stays with the section heading.`).join(" ");
  const longNote = Array.from({ length: 70 }, (_, i) => `TALLNOTE ${String(i + 1).padStart(2, "0")} stays on a measured line.`).join(" ");
  const sections = [];
  const plan = [
    [1, 6, "Short section SYN-01 under the letterhead."],
    [2, 2, "Section SYN-02 is short so its heading must not be sliced under the previous subtotal."],
    [3, 28, "Section SYN-03 fills more than one sheet. Limit Switch w/Cord is a one-line detail."],
    [4, 4, longLead],
    [5, 3, "Section SYN-05 is the last materials block before the summary."],
  ];
  for (const [n, count, lead] of plan) {
    const name = `Section SYN-${String(n).padStart(2, "0")}`;
    const pageClass = n === 1 ? "pp-grp-head" : "pp-grp-head pp-section-page";
    const rows = [];
    for (let i = 1; i <= count; i += 1) {
      const detail = n === 4 && i === 2 ? longNote : i % 4 === 0 ? "Limit Switch w/Cord" : `Detail SYN-${n}-${i} labels the synthetic feeder.`;
      const sub = i === count ? `<tr class="pp-grp-total"><td colspan="5">${name} subtotal</td><td class="num">$100.00</td></tr>` : "";
      rows.push(`<tbody class="pp-item" data-pp-section-end="${n}"><tr class="pp-line"><td class="pn">PN-${n}-${i}</td><td></td><td class="num">${i}</td><td class="unit">ea</td><td class="num">$10.00</td><td class="num">$10.00</td></tr><tr class="pp-line-note"><td colspan="6">${detail}</td></tr>${sub}</tbody>`);
    }
    sections.push(`<tbody class="${pageClass}" data-pp-section-end="${n}"><tr class="pp-grp-row"><th colspan="6">${name}<span class="pp-grp-count">${count} lines</span></th></tr></tbody><tbody class="pp-section-note" data-pp-section-end="${n}"><tr class="pp-section-blurb pp-section-lead"><td colspan="6"><div class="pp-note"><p>${lead}</p></div></td></tr></tbody><tbody class="pp-colhead" data-pp-section-end="${n}"><tr class="pp-colhead"><th>Part</th><th>Description</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit price</th><th class="num">Unit total</th></tr></tbody>${rows.join("")}`);
  }
  const badge = (label, fill) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="22" fill="${fill}"/><text x="24" y="28" text-anchor="middle" font-size="10" fill="white">${label}</text></svg>`)}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    :root { --font-sans: "IBM Plex Sans", sans-serif; --font-display: "IBM Plex Sans", sans-serif; --pp-ink:#16191d; --pp-sub:#4a5058; --pp-mute:#6b7078; --pp-rule:#e3e5e8; --pp-rule-strong:#c9cdd2; --pp-accent:#1f3a5f; }
    html, body { margin: 0; background: #fff; }
    ${proposalCss()}
  </style></head><body><div class="proposal-sheet"><div class="pp-preview"><div class="pp-measure">
  <article class="proposal-page pp pp-has-footer" data-runfoot="Synthetic Electric · Proposal SYN-000014-2026 · Rev 1">
  <table class="pp-frame"><tbody><tr><td>
  <header class="pp-letterhead"><div class="pp-brand"><p class="pp-wordmark">Synthetic Electric</p></div><div class="pp-docmark"><p class="pp-doctype">Proposal</p></div></header>
  <section class="pp-titleblock"><div class="pp-tb-cell"><p class="pp-label">Prepared for</p><p class="pp-client-name">Synthetic Mills</p></div><div class="pp-tb-cell"><p class="pp-label">Project</p><p class="pp-project">Fixture plant</p></div></section>
  <section class="pp-scope"><h2 class="pp-h">Scope of work</h2><p class="pp-prose">Synthetic scope only.</p></section>
  <section class="pp-schedule"><h2 class="pp-h">Schedule of values</h2><table class="pp-table"><colgroup><col class="col-pn"><col class="col-desc"><col class="col-qty"><col class="col-unit"><col class="col-money"><col class="col-money"></colgroup>${sections.join("")}</table></section>
  <section class="pp-close"><div class="pp-summary"><div><h2 class="pp-h">Summary</h2></div><table class="pp-totals"><tbody><tr class="grand"><th>Proposal total</th><td>$500.00</td></tr></tbody></table></div></section>
  <div class="pp-accept"><div class="pp-sign"><h2 class="pp-h">Acceptance</h2><p>The undersigned accepts this proposal.</p></div><section class="pp-terms"><h2 class="pp-h">Terms &amp; conditions</h2><p class="pp-terms-title">Standard commercial</p><pre>${Array.from({ length: 10 }, (_, i) => `${i + 1}. Synthetic term ${i + 1} stays in one column box.`).join("\n\n")}</pre></section></div>
  </td></tr></tbody></table>
  <section class="proposal-accred proposal-accred-footer"><img class="proposal-accred-logo" alt="ISO 9001" src="${badge("9001", "#1f4b99")}"><img class="proposal-accred-logo" alt="ISO 14001" src="${badge("14001", "#2e7d32")}"></section>
  </article></div><div class="pp-sheets"></div></div></div>
  <script type="module">${js}\nglobalThis.__atomsFor = atomsFor;</script>
  </body></html>`;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
    await page.setContent(html, { waitUntil: "load" });
    const pageH = (11 - 0.32 - 0.75) * 96 - 76;
    const atoms = await page.evaluate((pageH) => globalThis.__atomsFor(document.querySelector(".proposal-page"), pageH), pageH);
    const slices = pageSlices(atoms, pageH);
    assert.ok(slices.length >= 4, `pages ${slices.length}`);
    const wire = slices.map((slice) => ({
      pageStart: slice.pageStart,
      contentStart: slice.contentStart,
      contentEnd: Number.isFinite(slice.contentEnd) ? slice.contentEnd : null,
      repeatHeader: slice.repeatHeader,
    }));
    const problems = await page.evaluate(({ wire, pageH }) => {
      const source = document.querySelector(".proposal-page");
      const sheets = document.querySelector(".pp-sheets");
      const found = [];
      for (let i = 0; i < wire.length; i += 1) {
        const slice = wire[i];
        const article = document.createElement("article");
        article.className = "pp-sheet";
        const pad = document.createElement("div");
        pad.className = "pp-sheet-pad";
        pad.style.padding = "0.32in 0.6in 0.75in";
        const win = document.createElement("div");
        win.className = "pp-sheet-window";
        win.style.height = `${pageH}px`;
        const host = document.createElement("div");
        host.className = "pp-sheet-host";
        const head = slice.repeatHeader > 0 ? slice.repeatHeader : 0;
        host.style.marginTop = `${head}px`;
        const room = Math.max(0, pageH - head);
        if (slice.contentEnd != null) host.style.height = `${Math.min(room, Math.max(0, slice.contentEnd - slice.contentStart))}px`;
        const clone = source.cloneNode(true);
        clone.style.padding = "0";
        clone.style.margin = "0";
        clone.style.width = "100%";
        clone.style.maxWidth = "none";
        clone.style.transform = "none";
        host.appendChild(clone);
        const originEl = clone.querySelector(".pp-frame td") || clone;
        const padTop = Number.parseFloat(getComputedStyle(originEl).paddingTop) || 0;
        const delta = originEl.getBoundingClientRect().top + padTop - host.getBoundingClientRect().top;
        clone.style.transform = `translateY(${-(slice.contentStart + delta)}px)`;
        clone.querySelectorAll(".proposal-accred-footer").forEach((node) => node.remove());
        win.appendChild(host);
        if (slice.repeatHeader > 0) {
          const overlay = document.createElement("div");
          overlay.className = "pp pp-sheet-repeat";
          overlay.style.height = `${slice.repeatHeader}px`;
          const colhead = clone.querySelector("tr.pp-colhead");
          if (colhead) {
            const wrap = document.createElement("table");
            wrap.className = "pp-table";
            const cols = clone.querySelector("colgroup");
            if (cols) wrap.appendChild(cols.cloneNode(true));
            const body = document.createElement("tbody");
            const copy = colhead.cloneNode(true);
            copy.style.visibility = "visible";
            body.appendChild(copy);
            wrap.appendChild(body);
            overlay.appendChild(wrap);
          }
          win.appendChild(overlay);
        }
        const foot = document.createElement("div");
        foot.className = "pp-sheet-foot";
        const marks = source.querySelector(".proposal-accred-footer");
        if (marks) foot.appendChild(marks.cloneNode(true));
        pad.appendChild(win);
        pad.appendChild(foot);
        article.appendChild(pad);
        const run = document.createElement("p");
        run.className = "pp-sheet-run";
        run.textContent = "Synthetic Electric · Proposal SYN-000014-2026 · Rev 1";
        article.appendChild(run);
        sheets.appendChild(article);
        const sign = host.querySelector(".pp-accept");
        if (sign) {
          const frameTop = win.getBoundingClientRect().top;
          const signBox = sign.getBoundingClientRect();
          const signTop = signBox.top - frameTop;
          const signBottom = signBox.bottom - frameTop;
          const sliceBottom = host.getBoundingClientRect().bottom - frameTop;
          const keep = 12;
          if (signBottom > 1 && signTop < pageH - 1 && signBottom >= sliceBottom - 32) {
            const push = Math.floor(pageH - signBottom - keep);
            if (push >= 16) {
              const current = Number.parseFloat(getComputedStyle(sign).marginTop) || 0;
              sign.style.marginTop = `${current + push}px`;
            }
          }
        }
        const winBox = win.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        const footBox = foot.getBoundingClientRect();
        const bandTop = Math.max(winBox.top, hostBox.top);
        const bandBottom = Math.min(winBox.bottom, hostBox.bottom);
        const interesting = clone.querySelectorAll("tr.pp-grp-row, tr.pp-line, tr.pp-line-note, tr.pp-grp-total");
        for (const row of interesting) {
          const box = row.getBoundingClientRect();
          const visible = Math.min(box.bottom, bandBottom) - Math.max(box.top, bandTop);
          if (visible < 2) continue;
          const clippedTop = box.top < bandTop - 3 && box.bottom > bandTop + 3;
          const clippedBottom = box.bottom > bandBottom + 3 && box.top < bandBottom - 3;
          if (clippedTop || clippedBottom) {
            found.push(`${i + 1} ${row.className} ${row.textContent.trim().slice(0, 48)}`);
          }
          if (box.bottom > footBox.top + 1 && box.top < footBox.bottom - 1 && visible > 2) {
            found.push(`${i + 1} overlaps footer ${row.textContent.trim().slice(0, 40)}`);
          }
        }
      }
      return found.slice(0, 12);
    }, { wire, pageH });
    assert.deepEqual(problems, []);
    const dir = existsSync("/opt/cursor/artifacts") ? "/opt/cursor/artifacts" : tmpdir();
    mkdirSync(dir, { recursive: true });
    const pdfPath = join(dir, "proposal-stress.pdf");
    await page.pdf({ path: pdfPath, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" });
    const pages = Number(/Pages:\s+(\d+)/.exec(info)?.[1] || 0);
    assert.equal(pages, slices.length);
    const seen = [];
    for (let n = 1; n <= pages; n += 1) {
      const text = execFileSync("pdftotext", ["-f", String(n), "-l", String(n), "-layout", pdfPath, "-"], { encoding: "utf8" });
      const body = text.replace(/Page \d+ of \d+/g, "").replace(/\s+/g, " ").trim();
      assert.ok(body.length > 12, `blank page ${n}`);
      seen.push(text);
      execFileSync("pdftoppm", ["-f", String(n), "-l", String(n), "-png", "-r", "80", pdfPath, join(dir, `proposal-stress-p${n}`)]);
    }
    assert.ok(seen.some((text) => text.includes("TALLNOTE 01")));
    assert.ok(seen.some((text) => text.includes("TALLNOTE 70")));
    assert.ok(seen.some((text) => /accept/i.test(text)));
    assert.ok(seen.some((text) => text.includes("Synthetic term 10")));
    assert.ok(seen.some((text) => text.includes("Limit Switch w/Cord")));
  } finally {
    await browser.close();
  }
});

/**
 * The first section's keep-whole block (heading, description, column header,
 * first row) used to move onto the next sheet with the schedule heading when
 * it did not fit under the cover. This lead is about thirty wrapped lines, so
 * that block is most of a sheet and still shorter than one.
 */
function coverLeadText() {
  const bit = "SYN-LEAD stays with the section heading and wraps across the description column. ";
  let text = "";
  let n = 1;
  while (text.length < 3600) {
    text += `L${String(n).padStart(2, "0")} ${bit}`;
    n += 1;
  }
  return `${text.trim()} LEAD-TAIL`;
}

function coverFixtureHtml(guidesJs) {
  const lead = coverLeadText();
  const rowCount = 5;
  const rows = Array.from({ length: rowCount }, (_, n) => {
    const i = n + 1;
    const sub = i === rowCount
      ? `<tr class="pp-grp-total"><td colspan="5">Section SYN-01 subtotal</td><td class="num">$50.00</td></tr>`
      : "";
    return `<tbody class="pp-item" data-pp-section-end="1"><tr class="pp-line"><td class="pn">PN-SYN-${i}</td><td></td><td class="num">${i}</td><td class="unit">ea</td><td class="num">$10.00</td><td class="num">$10.00</td></tr><tr class="pp-line-note"><td colspan="6">Detail SYN-${i} labels the synthetic feeder.</td></tr>${sub}</tbody>`;
  }).join("");
  const mark = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="180" height="64"><rect width="180" height="64" fill="#1f3a5f"/></svg>`)}`;
  const badge = (label, fill) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="22" fill="${fill}"/><text x="24" y="28" text-anchor="middle" font-size="10" fill="white">${label}</text></svg>`)}`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    :root { --font-sans: "IBM Plex Sans", sans-serif; --font-display: sans-serif; --pp-ink:#16191d; --pp-sub:#4a5058; --pp-mute:#6b7078; --pp-rule:#e3e5e8; --pp-rule-strong:#c9cdd2; --pp-accent:#1f3a5f; }
    html, body { margin: 0; background: #fff; }
    ${proposalCss()}
  </style></head><body><div class="proposal-sheet"><div class="pp-preview"><div class="pp-measure">
  <article class="proposal-page pp pp-has-footer" data-runfoot="Synthetic Electric · Proposal SYN-FIXTURE">
  <table class="pp-frame"><tbody><tr><td>
  <header class="pp-letterhead"><div class="pp-brand"><img class="proposal-logo" alt="" src="${mark}"><p class="pp-wordmark">Synthetic Electric</p></div><div class="pp-docmark"><p class="pp-doctype">Proposal</p></div></header>
  <section class="pp-titleblock"><div class="pp-tb-cell"><p class="pp-label">Prepared for</p><p class="pp-client-name">Synthetic Mills</p></div><div class="pp-tb-cell"><p class="pp-label">Project</p><p class="pp-project">Fixture plant</p></div></section>
  <section class="pp-scope"><h2 class="pp-h">Scope of work</h2><p class="pp-prose">Synthetic scope only.</p></section>
  <section class="pp-schedule"><h2 class="pp-h">Schedule of values</h2><table class="pp-table"><colgroup><col class="col-pn"><col class="col-desc"><col class="col-qty"><col class="col-unit"><col class="col-money"><col class="col-money"></colgroup>
  <tbody class="pp-grp-head" data-pp-section-end="1"><tr class="pp-grp-row"><th colspan="6">Section SYN-01<span class="pp-grp-count">${rowCount} lines</span></th></tr></tbody>
  <tbody class="pp-section-note" data-pp-section-end="1"><tr class="pp-section-blurb pp-section-lead"><td colspan="6"><div class="pp-note"><p>${lead}</p></div></td></tr></tbody>
  <tbody class="pp-colhead" data-pp-section-end="1"><tr class="pp-colhead"><th>Part</th><th>Description</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit price</th><th class="num">Unit total</th></tr></tbody>
  ${rows}
  <tbody class="pp-grp-head pp-section-page" data-pp-section-end="2"><tr class="pp-grp-row"><th colspan="6">Section SYN-02<span class="pp-grp-count">1 line</span></th></tr></tbody>
  <tbody class="pp-section-note" data-pp-section-end="2"><tr class="pp-section-blurb pp-section-lead"><td colspan="6"><div class="pp-note"><p>Section SYN-02 is a short follow-on.</p></div></td></tr></tbody>
  <tbody class="pp-colhead" data-pp-section-end="2"><tr class="pp-colhead"><th>Part</th><th>Description</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit price</th><th class="num">Unit total</th></tr></tbody>
  <tbody class="pp-item" data-pp-section-end="2"><tr class="pp-line"><td class="pn">PN-SYN-B</td><td></td><td class="num">1</td><td class="unit">ea</td><td class="num">$5.00</td><td class="num">$5.00</td></tr><tr class="pp-line-note"><td colspan="6">Detail SYN-B stays on its sheet.</td></tr></tbody>
  </table></section>
  <section class="pp-close"><div class="pp-summary"><div><h2 class="pp-h">Summary</h2></div><table class="pp-totals"><tbody><tr class="grand"><th>Proposal total</th><td>$55.00</td></tr></tbody></table></div></section>
  <div class="pp-accept"><div class="pp-sign"><h2 class="pp-h">Acceptance</h2><p>The undersigned accepts this proposal.</p></div></div>
  </td></tr></tbody></table>
  <section class="proposal-accred proposal-accred-footer"><img class="proposal-accred-logo" alt="ISO 9001" src="${badge("9001", "#1f4b99")}"><img class="proposal-accred-logo" alt="ISO 14001" src="${badge("14001", "#2e7d32")}"></section>
  </article></div><div class="pp-sheets"></div></div></div>
  <script type="module">${guidesJs}\nglobalThis.__atomsFor = atomsFor;</script>
  </body></html>`;
}

/** Page count from before the description-lead split: a keep-whole block with no measured lines moves whole. */
function pagesBeforeLeadSplit(atoms, pageH) {
  const copy = atoms.map((atom) => ({ ...atom, guards: atom.guards?.map((guard) => ({ ...guard })), lineTops: atom.lineTops?.slice() }));
  for (const atom of copy) {
    if (!atom.keepWhole || atom.bottom - atom.top > pageH + 0.5) continue;
    delete atom.lineTops;
    delete atom.lineHeight;
    delete atom.lineOrigin;
  }
  return pageSlices(copy, pageH);
}

test("a long first-section description fills the cover instead of adding a blank page", async (t) => {
  if (!CHROME) {
    t.skip("system Chrome is not installed");
    return;
  }
  let pdftotext = true;
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
  } catch (err) {
    if (err && err.code === "ENOENT") pdftotext = false;
    else throw err;
  }
  if (!pdftotext) {
    t.skip("pdftotext is not installed");
    return;
  }
  const guides = readFileSync(new URL("../src/components/proposal-page-guides.tsx", import.meta.url), "utf8");
  const start = guides.indexOf("function pushSectionHeading");
  const end = guides.indexOf("/**\n * A terms section taller than a sheet");
  const js = ts.transpileModule(guides.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
    await page.setContent(coverFixtureHtml(js), { waitUntil: "load" });
    const pageH = (11 - 0.32 - 0.75) * 96 - 76;
    const atoms = await page.evaluate((pageH) => globalThis.__atomsFor(document.querySelector(".proposal-page"), pageH), pageH);
    const lead = atoms.find((atom) => atom.keepWhole && (atom.lineTops?.length ?? 0) >= 3);
    assert.ok(lead, "the first section did not keep its description lines");
    assert.ok(lead.lineTops.length >= 29, `description lines ${lead.lineTops.length}`);
    assert.ok(lead.bottom - lead.top < pageH + 0.5, "the block is taller than a sheet");
    assert.ok(lead.bottom > pageH, "the block still fits under the cover");
    const after = pageSlices(atoms, pageH);
    const before = pagesBeforeLeadSplit(atoms, pageH);
    assert.equal(after.length, before.length - 1, `pages ${after.length} vs ${before.length}`);
    const wireOf = (slices) => slices.map((slice) => ({
      pageStart: slice.pageStart,
      contentStart: slice.contentStart,
      contentEnd: Number.isFinite(slice.contentEnd) ? slice.contentEnd : null,
      repeatHeader: slice.repeatHeader,
    }));
    const paint = (wire) => page.evaluate(({ wire, pageH }) => {
      const source = document.querySelector(".proposal-page");
      const sheets = document.querySelector(".pp-sheets");
      sheets.replaceChildren();
      const found = [];
      for (let i = 0; i < wire.length; i += 1) {
        const slice = wire[i];
        const article = document.createElement("article");
        article.className = "pp-sheet";
        const pad = document.createElement("div");
        pad.className = "pp-sheet-pad";
        pad.style.padding = "0.32in 0.6in 0.75in";
        const win = document.createElement("div");
        win.className = "pp-sheet-window";
        win.style.height = `${pageH}px`;
        const host = document.createElement("div");
        host.className = "pp-sheet-host";
        const head = slice.repeatHeader > 0 ? slice.repeatHeader : 0;
        host.style.marginTop = `${head}px`;
        const room = Math.max(0, pageH - head);
        if (slice.contentEnd != null) host.style.height = `${Math.min(room, Math.max(0, slice.contentEnd - slice.contentStart))}px`;
        const clone = source.cloneNode(true);
        clone.style.padding = "0";
        clone.style.margin = "0";
        clone.style.width = "100%";
        clone.style.maxWidth = "none";
        clone.style.transform = "none";
        host.appendChild(clone);
        const originEl = clone.querySelector(".pp-frame td") || clone;
        const padTop = Number.parseFloat(getComputedStyle(originEl).paddingTop) || 0;
        const delta = originEl.getBoundingClientRect().top + padTop - host.getBoundingClientRect().top;
        clone.style.transform = `translateY(${-(slice.contentStart + delta)}px)`;
        clone.querySelectorAll(".proposal-accred-footer").forEach((node) => node.remove());
        win.appendChild(host);
        if (slice.repeatHeader > 0) {
          const overlay = document.createElement("div");
          overlay.className = "pp pp-sheet-repeat";
          overlay.style.height = `${slice.repeatHeader}px`;
          const colhead = clone.querySelector("tr.pp-colhead");
          if (colhead) {
            const wrap = document.createElement("table");
            wrap.className = "pp-table";
            const cols = clone.querySelector("colgroup");
            if (cols) wrap.appendChild(cols.cloneNode(true));
            const body = document.createElement("tbody");
            const copy = colhead.cloneNode(true);
            copy.style.visibility = "visible";
            body.appendChild(copy);
            wrap.appendChild(body);
            overlay.appendChild(wrap);
          }
          win.appendChild(overlay);
        }
        const foot = document.createElement("div");
        foot.className = "pp-sheet-foot";
        const marks = source.querySelector(".proposal-accred-footer");
        if (marks) foot.appendChild(marks.cloneNode(true));
        pad.appendChild(win);
        pad.appendChild(foot);
        article.appendChild(pad);
        const run = document.createElement("p");
        run.className = "pp-sheet-run";
        run.textContent = "Synthetic Electric · Proposal SYN-FIXTURE";
        article.appendChild(run);
        const num = document.createElement("p");
        num.className = "pp-sheet-page";
        num.textContent = `Page ${i + 1} of ${wire.length}`;
        article.appendChild(num);
        sheets.appendChild(article);
        const winBox = win.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        const bandTop = Math.max(winBox.top, hostBox.top);
        const bandBottom = Math.min(winBox.bottom, hostBox.bottom);
        for (const row of clone.querySelectorAll("tr.pp-grp-row, tr.pp-colhead, tr.pp-line, tr.pp-line-note, tr.pp-grp-total")) {
          const box = row.getBoundingClientRect();
          const visible = Math.min(box.bottom, bandBottom) - Math.max(box.top, bandTop);
          if (visible < 2) continue;
          const clippedTop = box.top < bandTop - 3 && box.bottom > bandTop + 3;
          const clippedBottom = box.bottom > bandBottom + 3 && box.top < bandBottom - 3;
          if (clippedTop || clippedBottom) found.push(`${i + 1} ${row.className} ${row.textContent.trim().slice(0, 48)}`);
        }
      }
      return found.slice(0, 12);
    }, { wire, pageH });
    const readPages = (pdfPath) => {
      const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" });
      const count = Number(/Pages:\s+(\d+)/.exec(info)?.[1] || 0);
      const texts = [];
      for (let n = 1; n <= count; n += 1) {
        texts.push(execFileSync("pdftotext", ["-f", String(n), "-l", String(n), "-layout", pdfPath, "-"], { encoding: "utf8" }));
      }
      return texts;
    };
    const dir = existsSync("/opt/cursor/artifacts") ? "/opt/cursor/artifacts" : tmpdir();
    mkdirSync(dir, { recursive: true });
    const shoot = (pdfPath, prefix) => {
      for (const n of [1, 2]) {
        execFileSync("pdftoppm", ["-f", String(n), "-l", String(n), "-png", "-r", "130", "-singlefile", pdfPath, join(dir, `${prefix}-p${n}`)]);
      }
    };
    assert.deepEqual(await paint(wireOf(before)), []);
    const beforePdf = join(dir, "proposal-cover-before.pdf");
    await page.pdf({ path: beforePdf, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    const beforeText = readPages(beforePdf);
    shoot(beforePdf, "proposal-cover-before");
    assert.deepEqual(await paint(wireOf(after)), []);
    const afterPdf = join(dir, "proposal-cover-after.pdf");
    await page.pdf({ path: afterPdf, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    const afterText = readPages(afterPdf);
    shoot(afterPdf, "proposal-cover-after");
    assert.equal(beforeText.length, before.length);
    assert.equal(afterText.length, after.length);
    assert.equal(afterText.length, beforeText.length - 1);
    const flat = (text) => text.replace(/\s+/g, "").toUpperCase();
    const beforeCover = beforeText[0] ?? "";
    const afterCover = afterText[0] ?? "";
    assert.match(flat(beforeCover), /SCOPEOFWORK/);
    assert.doesNotMatch(flat(beforeCover), /SCHEDULEOFVALUES/);
    assert.doesNotMatch(beforeCover, /L01/);
    assert.match(flat(afterCover), /SCOPEOFWORK/);
    assert.match(flat(afterCover), /SCHEDULEOFVALUES/);
    assert.match(afterCover, /Section SYN-01/);
    assert.match(afterCover, /L01/);
    assert.doesNotMatch(afterCover, /LEAD-TAIL/);
    assert.doesNotMatch(afterCover, /PN-SYN-1/);
    const withRow = afterText.find((text) => text.includes("PN-SYN-1"));
    assert.ok(withRow, "the first part row is missing");
    assert.match(withRow, /LEAD-TAIL/);
    assert.match(flat(withRow), /UNITPRICE/);
    for (const text of afterText) {
      const body = text.replace(/Page \d+ of \d+/g, "").replace(/\s+/g, " ").trim();
      assert.ok(body.length > 12, `blank page ${JSON.stringify(text.slice(0, 80))}`);
    }
    const acceptance = afterText.filter((text) => /undersigned accepts/i.test(text));
    assert.equal(acceptance.length, 1);
    assert.match(afterText.join("\n"), /Section SYN-02/);
  } finally {
    await browser.close();
  }
});
