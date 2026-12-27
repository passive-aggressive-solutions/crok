import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHOICE_LABEL, REVIEW_CHOICES, REVIEW_ROWS } from "./contract-review-core.ts";

const root = join(import.meta.dirname, "..", "..");
const require = createRequire(import.meta.url);

type Bits = {
  ReviewHours: (props: { hours: number }) => ReactElement;
  ReviewNote: (props: {
    label: string;
    value: string;
    disabled: boolean;
    open: boolean;
    onOpen: () => void;
    onChange: (value: string) => void;
  }) => ReactElement;
  ReviewDate: (props: {
    label: string;
    value: string;
    disabled: boolean;
    onChange: (value: string) => void;
  }) => ReactElement;
  SignerSelect: (props: {
    label: string;
    value: string;
    options: { userId: string; name: string; roleLabel: string }[];
    disabled: boolean;
    onChange: (userId: string) => void;
  }) => ReactElement;
};

let bits: Bits;
let bundleDir = "";

async function loadBits() {
  const rolldownPath = require.resolve("rolldown");
  const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown: (options: Record<string, unknown>) => Promise<{
      write: (options: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, "contract-review-bits-"));
  const bundle = await rolldownMod.rolldown({
    cwd: root,
    input: join(root, "src/components/contract-review-bits.tsx"),
    external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    resolve: { alias: { "@": join(root, "src") } },
  });
  try {
    await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "contract-review-bits.mjs" });
  } finally {
    await bundle.close();
  }
  bits = (await import(pathToFileURL(join(bundleDir, "contract-review-bits.mjs")).href)) as Bits;
}

function visible(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

describe("contract review form controls", () => {
  before(async () => {
    await loadBits();
  });
  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("rounds hours, hides an empty note, and sizes the date", () => {
    const hours = visible(renderToString(createElement(bits.ReviewHours, { hours: 678.6674999999998 })));
    assert.match(hours, /Hours 678\.67/);
    assert.doesNotMatch(hours, /678\.6674999999998/);
    const closed = visible(renderToString(
      createElement(bits.ReviewNote, {
        label: "Shop resources",
        value: "",
        disabled: false,
        open: false,
        onOpen: () => undefined,
        onChange: () => undefined,
      }),
    ));
    assert.match(closed, /\+ Add note/);
    assert.doesNotMatch(closed, /<textarea/);
    const open = visible(renderToString(
      createElement(bits.ReviewNote, {
        label: "Shop resources",
        value: "Move the feeder",
        disabled: false,
        open: true,
        onOpen: () => undefined,
        onChange: () => undefined,
      }),
    ));
    assert.match(open, /<textarea/);
    assert.match(open, /Move the feeder/);
    assert.doesNotMatch(open, /\+ Add note/);
    const locked = renderToString(
      createElement(bits.ReviewNote, {
        label: "Shop resources",
        value: "",
        disabled: true,
        open: false,
        onOpen: () => undefined,
        onChange: () => undefined,
      }),
    );
    assert.equal(locked, "");
    const date = visible(renderToString(
      createElement(bits.ReviewDate, { label: "Bid due date", value: "2026-04-02", disabled: false, onChange: () => undefined }),
    ));
    assert.match(date, /review-date-input/);
    assert.match(date, /review-date-label/);
    assert.match(date, /type="date"/);
    assert.match(date, /Bid due date/);
    assert.doesNotMatch(date, /min-w-\[15rem\]/);
  });

  it("lists the people who can sign and keeps the empty choice", () => {
    const html = visible(renderToString(
      createElement(bits.SignerSelect, {
        label: "Signature 1",
        value: "",
        disabled: false,
        onChange: () => undefined,
        options: [
          { userId: "signer-a", name: "Signer A", roleLabel: "Engineering Supervisor" },
          { userId: "signer-b", name: "Signer B", roleLabel: "Business Manager" },
        ],
      }),
    ));
    assert.match(html, /Choose who signs/);
    assert.match(html, /Signer A · Engineering Supervisor/);
    assert.match(html, /Signer B · Business Manager/);
    assert.match(html, /aria-label="Signature 1"/);
    const held = visible(renderToString(
      createElement(bits.SignerSelect, {
        label: "Signature 2",
        value: "signer-b",
        disabled: true,
        onChange: () => undefined,
        options: [{ userId: "signer-b", name: "Signer B", roleLabel: "Business Manager" }],
      }),
    ));
    assert.match(held, /disabled/);
    assert.match(held, /Signer B · Business Manager/);
  });
});

describe("contract review is one page on a desktop and in print", () => {
  const form = readFileSync(join(root, "src/components/contract-review-form.tsx"), "utf8");
  const css = readFileSync(join(root, "src/styles.css"), "utf8");
  const sheet = css.slice(css.indexOf("Contract review is one screen"));

  it("puts considerations in two columns on a wide screen and one column on a phone", () => {
    assert.match(form, /contract-review-groups grid min-w-0 grid-cols-1/);
    assert.match(form, /xl:grid-cols-2/);
    assert.match(form, /contract-review-fields grid min-w-0/);
    assert.match(form, /contract-review-choices/);
    assert.match(form, /contract-review-dates/);
    assert.match(form, /ReviewHours hours=\{hours\}/);
    const card = form.slice(form.indexOf("contract-review-groups"), form.indexOf("contract-review-foot"));
    assert.match(card, /Engineering date/);
    assert.match(card, /Install date/);
    assert.match(card, /Manufacturing estimated date/);
    assert.match(card, /Credit approved date/);
    assert.match(card, /<ReviewHours/);
    assert.doesNotMatch(form, /overflow-y-auto/);
    assert.match(css, /--review-date-w/);
    assert.match(css, /grid-column: 1 \/ -1/);
  });

  it("keeps the consideration fields and the radio values", () => {
    assert.deepEqual(
      REVIEW_ROWS.map((row) => [row.key, row.label]),
      [
        ["estimating", "Estimating resources"],
        ["eng_inhouse", "Engineering in-house resources"],
        ["eng_onsite", "Engineering onsite resources"],
        ["dates", "Scheduled dates"],
        ["shop", "Manufacturing resources"],
        ["shop_schedule", "Manufacturing schedule"],
        ["credit", "New customer credit approved"],
      ],
    );
    assert.deepEqual([...REVIEW_CHOICES], ["as_is", "with_changes", "not_feasible", "na"]);
    assert.equal(CHOICE_LABEL.as_is, "Feasible as is");
    assert.equal(CHOICE_LABEL.with_changes, "Feasible with changes");
    assert.equal(CHOICE_LABEL.not_feasible, "Not feasible");
    assert.equal(CHOICE_LABEL.na, "N/A");
    assert.match(form, /REVIEW_ROWS\.map/);
    assert.match(form, /REVIEW_CHOICES\.map/);
    assert.match(form, /CHOICE_LABEL\[choice\]/);
    assert.match(form, /name=\{row\.key\}/);
    assert.match(form, /type="radio"/);
    for (const label of ["Bid due date", "Engineering date", "Install date", "Manufacturing estimated date", "Credit approved date"]) {
      assert.match(form, new RegExp(label));
    }
  });

  it("puts Signature 1 and Signature 2 on one row under the considerations", () => {
    const groupsAt = form.indexOf("contract-review-groups");
    const footAt = form.indexOf("contract-review-foot");
    const signsAt = form.indexOf("contract-review-signs");
    const reasonAt = form.indexOf("review.gate.reason");
    assert.ok(groupsAt > 0 && footAt > groupsAt && reasonAt > footAt && signsAt > footAt);
    assert.match(form, /contract-review-signs grid min-w-0 grid-cols-1[\s\S]*xl:grid-cols-2/);
    assert.match(form, /contract-review-notice/);
    assert.match(form, /data-testid=\{`signature-\$\{slot\}`\}/);
    assert.match(form, /Choose who signs|SignerSelect/);
    assert.match(form, /saveContractReviewForm/);
    assert.match(form, /Answer every consideration|review\.gate\.reason/);
    assert.match(form, /header\?\.companyName \|\| "Company name is not set\."/);
  });

  it("prints the sheet on one Letter page and lets a phone scroll without sideways overflow", () => {
    const printAt = css.indexOf("/* Contract review print");
    const open = css.indexOf("@media print", printAt);
    const next = css.indexOf("@media print", open + 1);
    const printed = css.slice(open, next);
    assert.ok(printAt > 0 && open > printAt && next > open);
    assert.match(printed, /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/);
    assert.match(printed, /break-inside: avoid/);
    assert.match(printed, /font-size: 11pt/);
    assert.equal(css.lastIndexOf("@media print"), next);
    assert.match(sheet, /@media \(max-width: 1279px\)/);
    assert.match(sheet, /min-width: 0 !important/);
    assert.match(css, /@page \{[^}]*size: letter/s);
  });
});
