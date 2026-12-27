import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { installOfficeFrameGuard } from "../src/lib/office-frame-guard.mjs";
import { officeFrameAllow, officeFrameDropsSandbox } from "../src/lib/office-load-core.ts";

const TOKENS = [
  "autoplay",
  "clipboard-write",
  "clipboard-read",
  "storage-access",
  "cross-origin-isolated",
];

function stamp(frame) {
  frame.dataset.stampedWhileConnected = frame.isConnected ? "yes" : "no";
  frame.setAttribute("allow", officeFrameAllow(frame.getAttribute("allow")));
  if (officeFrameDropsSandbox(frame.getAttribute("sandbox"))) frame.removeAttribute("sandbox");
}

function allowHas(allow, token) {
  return new RegExp(`(?:^|; )${token}(?:;|$)`).test(allow || "");
}

/** Enough of a DOM to run the same insertion calls DocsAPI makes. */
function dom() {
  function el(tag) {
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: "",
      name: "",
      parentNode: null,
      childNodes: [],
      dataset: {},
      attrs: new Map(),
      get isConnected() {
        let current = this;
        while (current) {
          if (current.connected) return true;
          current = current.parentNode;
        }
        return false;
      },
      setAttribute(name, value) {
        this.attrs.set(name, String(value));
      },
      getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
      },
      hasAttribute(name) {
        return this.attrs.has(name);
      },
      removeAttribute(name) {
        this.attrs.delete(name);
      },
      appendChild(child) {
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      },
      insertBefore(child, before) {
        child.parentNode = this;
        const at = this.childNodes.indexOf(before);
        if (at < 0) this.childNodes.push(child);
        else this.childNodes.splice(at, 0, child);
        return child;
      },
      replaceChild(child, old) {
        const at = this.childNodes.indexOf(old);
        if (at < 0) throw new Error("not a child");
        old.parentNode = null;
        child.parentNode = this;
        this.childNodes[at] = child;
        return old;
      },
      replaceChildren(...children) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        for (const child of children) {
          if (typeof child === "string") continue;
          child.parentNode = this;
          this.childNodes.push(child);
        }
      },
      insertAdjacentElement(_where, child) {
        return this.appendChild(child);
      },
      replaceWith(...children) {
        const parent = this.parentNode;
        if (!parent) return;
        const at = parent.childNodes.indexOf(this);
        this.parentNode = null;
        const next = children.filter((child) => typeof child !== "string");
        parent.childNodes.splice(at, 1, ...next);
        for (const child of next) child.parentNode = parent;
      },
    };
    return node;
  }
  const parent = el("div");
  parent.connected = true;
  const slot = el("div");
  slot.id = "crok-office-word-1";
  parent.appendChild(slot);
  return { el, parent, slot };
}

test("the office iframe is stamped before insertion, even with no id", () => {
  const host = readFileSync(new URL("../src/components/office-host.tsx", import.meta.url), "utf8");
  const guardAt = host.indexOf("installOfficeFrameGuard");
  const editorAt = host.indexOf("new window.DocsAPI.DocEditor");
  assert.ok(guardAt > 0 && editorAt > guardAt);
  assert.match(host, /finally\s*\{[^}]*releaseFrameGuard\(\)/);

  const { el, parent, slot } = dom();
  const release = installOfficeFrameGuard(parent, slot, stamp);
  const iframe = el("iframe");
  iframe.setAttribute("allow", "autoplay; camera; microphone; display-capture; clipboard-write");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.name = "frameEditor";
  parent.replaceChild(iframe, slot);
  release();

  assert.equal(iframe.id, "");
  assert.equal(iframe.isConnected, true);
  assert.equal(iframe.dataset.stampedWhileConnected, "no");
  assert.equal(iframe.hasAttribute("sandbox"), false);
  assert.equal(slot.isConnected, false);
  for (const token of TOKENS)
    assert.equal(allowHas(iframe.getAttribute("allow"), token), true, token);

  const later = el("iframe");
  later.setAttribute("allow", "clipboard-write");
  parent.appendChild(later);
  assert.equal(later.dataset.stampedWhileConnected, undefined);

  const cell = el("div");
  cell.id = "crok-office-cell-1";
  parent.appendChild(cell);
  const releaseCell = installOfficeFrameGuard(parent, cell, stamp);
  const viaReplaceWith = el("iframe");
  viaReplaceWith.setAttribute("allow", "clipboard-write");
  viaReplaceWith.name = "frameEditor";
  cell.replaceWith(viaReplaceWith);
  releaseCell();
  assert.equal(viaReplaceWith.dataset.stampedWhileConnected, "no");
  assert.equal(viaReplaceWith.isConnected, true);
  assert.equal(allowHas(viaReplaceWith.getAttribute("allow"), "storage-access"), true);
  assert.equal(allowHas(viaReplaceWith.getAttribute("allow"), "cross-origin-isolated"), true);
});

const CHROME = ["/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(
  (path) => existsSync(path),
);

test(
  "a real inserted iframe receives the allow tokens before it is connected",
  { skip: CHROME ? false : "no local Chrome" },
  async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage();
      await page.setContent(
        '<!doctype html><div id="wrap"><div id="crok-office-word-1"></div></div>',
      );
      const guardSrc = readFileSync(
        new URL("../src/lib/office-frame-guard.mjs", import.meta.url),
        "utf8",
      ).replace(/^export /gm, "");
      await page.addScriptTag({
        type: "module",
        content: `${guardSrc}\nwindow.__officeFrameGuard = { installOfficeFrameGuard };\n`,
      });
      const inserted = await page.evaluate(() => {
        const stamp = (frame) => {
          frame.dataset.stampedWhileConnected = frame.isConnected ? "yes" : "no";
          const tokens = new Set(
            String(frame.getAttribute("allow") || "")
              .split(";")
              .map((part) => part.trim())
              .filter(Boolean),
          );
          for (const token of ["clipboard-read", "storage-access", "cross-origin-isolated"])
            tokens.add(token);
          frame.setAttribute("allow", [...tokens].join("; "));
          if (String(frame.getAttribute("sandbox") || "").trim()) frame.removeAttribute("sandbox");
        };
        const slot = document.getElementById("crok-office-word-1");
        const parent = slot.parentNode;
        const release = window.__officeFrameGuard.installOfficeFrameGuard(parent, slot, stamp);
        const iframe = document.createElement("iframe");
        iframe.setAttribute(
          "allow",
          "autoplay; camera; microphone; display-capture; clipboard-write",
        );
        iframe.setAttribute("sandbox", "allow-scripts");
        iframe.name = "frameEditor";
        iframe.src = "about:blank";
        parent.replaceChild(iframe, slot);
        release();
        const other = document.createElement("div");
        other.id = "crok-office-cell-1";
        parent.appendChild(other);
        const releaseOther = window.__officeFrameGuard.installOfficeFrameGuard(
          parent,
          other,
          stamp,
        );
        const viaReplaceWith = document.createElement("iframe");
        viaReplaceWith.setAttribute("allow", "clipboard-write");
        viaReplaceWith.name = "frameEditor";
        other.replaceWith(viaReplaceWith);
        releaseOther();
        return {
          id: iframe.id,
          connected: iframe.isConnected,
          allow: iframe.getAttribute("allow"),
          sandbox: iframe.hasAttribute("sandbox"),
          stampedWhileConnected: iframe.dataset.stampedWhileConnected,
          foundBySlotId: document.getElementById("crok-office-word-1") instanceof HTMLIFrameElement,
          replaceWithAllow: viaReplaceWith.getAttribute("allow"),
          replaceWithStamp: viaReplaceWith.dataset.stampedWhileConnected,
        };
      });
      assert.equal(inserted.id, "");
      assert.equal(inserted.connected, true);
      assert.equal(inserted.foundBySlotId, false);
      assert.equal(inserted.sandbox, false);
      assert.equal(inserted.stampedWhileConnected, "no");
      assert.equal(inserted.replaceWithStamp, "no");
      for (const token of TOKENS)
        assert.match(inserted.allow, new RegExp(`(?:^|; )${token}(?:;|$)`));
      assert.match(inserted.replaceWithAllow, /storage-access/);
      assert.match(inserted.replaceWithAllow, /cross-origin-isolated/);
    } finally {
      await browser.close();
    }
  },
);
