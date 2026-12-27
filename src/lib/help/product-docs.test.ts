import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { stripIndexedText } from "../ai-extract.ts";
import { helpBlocks } from "./help-markdown.ts";
import { HELP_DOCS, helpDocChunks, helpDocRepoPath, withBundledHelp } from "./product-docs.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const walkthrough = HELP_DOCS.find((doc) => doc.id === "estimate-builder-walkthrough");

function read(rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

describe("estimate builder walkthrough help", () => {
  it("is in the help index and the chunks come from that markdown file", () => {
    assert.ok(walkthrough);
    assert.equal(helpDocRepoPath(walkthrough), "docs/estimate-builder-walkthrough.md");
    const raw = read(helpDocRepoPath(walkthrough));
    const text = stripIndexedText(raw);
    assert.ok(text.length > 40);
    const chunks = helpDocChunks(walkthrough.file, raw);
    assert.ok(chunks.length > 0);
    assert.equal(chunks.every((chunk) => chunk.source === "doc" && chunk.sourceKey === walkthrough.file), true);
    assert.equal(chunks.every((chunk) => chunk.audience === "any" && chunk.screenId === ""), true);
    assert.ok(chunks[0]?.body.includes(text.slice(0, 40)));
    const filled = withBundledHelp([], { [walkthrough.file]: raw });
    assert.equal(filled.length, chunks.length);
    assert.equal(filled[0]?.sourceKey, walkthrough.file);
    const kept = withBundledHelp(chunks, { [walkthrough.file]: `${raw}\nnot from the file` });
    assert.equal(kept.length, chunks.length);
    assert.equal(kept.some((chunk) => chunk.body.includes("not from the file")), false);
    assert.deepEqual(withBundledHelp([], { "other.md": "hello" }), []);
    assert.deepEqual(helpDocChunks("other.md", raw), []);
  });

  it("renders every line of the source file and does not keep a second copy", () => {
    assert.ok(walkthrough);
    const raw = read(helpDocRepoPath(walkthrough));
    const rendered = helpBlocks(raw)
      .flatMap((block) => (block.kind === "ul" ? block.items : [block.text]))
      .join("\n")
      .replaceAll("**", "");
    for (const line of raw.split("\n")) {
      const plain = line.trim().replace(/^#{1,2} /, "").replace(/^- /, "").replaceAll("**", "");
      if (!plain) continue;
      assert.ok(rendered.includes(plain), plain);
    }
    const bundled = read("src/lib/help/product-doc-text.ts");
    assert.match(bundled, /docs\/estimate-builder-walkthrough\.md\?raw/);
    assert.ok(bundled.length < 500);
    const link = read("src/components/help-doc-link.tsx");
    assert.match(link, /BUNDLED_HELP_DOCS/);
    assert.match(link, /data-testid="builder-help"/);
    assert.match(link, /aria-label="Help"/);
    assert.match(link, /data-testid="builder-walkthrough"/);
    assert.match(link, /createPortal\([\s\S]*document\.body/);
    const builder = read("src/components/estimate-builder.tsx");
    assert.match(builder, /BuilderWalkthroughHelp/);
    const brain = read("src/lib/helper-brain.ts");
    assert.match(brain, /withBundledHelp\(chunks, BUNDLED_HELP_DOCS\)/);
  });

  it("the package file list installs the walkthrough next to the app", () => {
    const deb = read("packaging/build-deb.sh");
    const staged = /install -m 644 "\$repo\/(docs\/estimate-builder-walkthrough\.md)" "\$app\/(docs\/estimate-builder-walkthrough\.md)"/.exec(deb);
    assert.ok(staged);
    assert.match(deb, /cp -a "\$repo\/\.output" "\$app\/\.output"/);
    const source = read(staged[1]);
    const stage = mkdtempSync(join(tmpdir(), "crok-help-"));
    try {
      const dest = join(stage, "opt/crok/app", staged[2]);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(root, staged[1]), dest);
      assert.equal(readFileSync(dest, "utf8"), source);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });
});
