import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { after, before, describe, it } from "node:test";
import { lineMarkups } from "./totals.ts";
import { lineOpensAssembly, assemblyMiscShare, type AssemblyMemberView } from "./assembly-expand-core.ts";
import {
  assemblyPartNumbers,
  childOnLineAssembly,
  commitAssemblyChildMisc,
  readLineAssembly,
} from "./assembly-expand-db.ts";
import type { LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);

type ExpandModule = {
  AssemblyExpandButton: (props: {
    open: boolean;
    controls?: string;
    label: string;
    onToggle: () => void;
  }) => ReactElement;
  AssemblyChildRows: (props: {
    panelId: string;
    lineQty: number;
    unitCost: number;
    shopPct: number;
    members: readonly AssemblyMemberView[];
    canEdit: boolean;
    pending?: boolean;
    onBlock: (blockId: number, mode: "shop" | "zero" | "rate", pct: number | null) => void;
  }) => ReactElement;
};

let view: ExpandModule;
let bundleDir = "";

const members: AssemblyMemberView[] = [
  { partId: 1, partNumber: "COIL-A", description: "Coil", memberQty: 1, unitCost: 40, miscApplies: true, supplied: false },
  { partId: 2, partNumber: "COIL-B", description: "Second coil", memberQty: 1, unitCost: 60, miscApplies: false, supplied: false },
  { partId: 3, partNumber: "GIFT-1", description: "Supplied extra", memberQty: 1, unitCost: 500, miscApplies: true, supplied: true },
];

async function loadView() {
  const rolldownPath = require.resolve("rolldown");
  const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown: (options: Record<string, unknown>) => Promise<{
      write: (options: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, "assembly-expand-"));
  const bundle = await rolldownMod.rolldown({
    cwd: root,
    input: join(root, "src/components/assembly-expand.tsx"),
    external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  });
  try {
    await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "assembly-expand.mjs" });
  } finally {
    await bundle.close();
  }
  view = (await import(pathToFileURL(join(bundleDir, "assembly-expand.mjs")).href)) as ExpandModule;
}

function panel(canEdit: boolean, rows: readonly AssemblyMemberView[] = members) {
  return renderToString(
    createElement(view.AssemblyChildRows, {
      panelId: "parts-1",
      lineQty: 3,
      unitCost: 100,
      shopPct: 0.045,
      members: rows,
      canEdit,
      onBlock: () => undefined,
    }),
  );
}

describe("assembly expand on an estimate line", () => {
  before(async () => {
    await loadView();
  });
  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("opens from the line and lists each part under it", () => {
    const closed = renderToString(
      createElement(view.AssemblyExpandButton, {
        open: false,
        label: "Drive package",
        onToggle: () => undefined,
      }),
    );
    assert.match(closed, /<button/);
    assert.match(closed, /type="button"/);
    assert.match(closed, /aria-expanded="false"/);
    assert.match(closed, /aria-label="Show parts in Drive package"/);
    assert.doesNotMatch(closed, /tabindex="-1"/);
    assert.match(closed, /class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted hover:text-fg"/);
    assert.match(closed, /class="inline-block text-xs"/);
    assert.doesNotMatch(closed, /font-bold|text-2xl|assembly-expand-hit|rotate-90|text-stroke/);
    const open = renderToString(
      createElement(view.AssemblyExpandButton, {
        open: true,
        controls: "parts-1",
        label: "Drive package",
        onToggle: () => undefined,
      }),
    );
    assert.match(open, /aria-expanded="true"/);
    assert.match(open, /aria-controls="parts-1"/);
    assert.match(open, /type="button"/);
    assert.doesNotMatch(open, /tabindex="-1"/);
    assert.match(open, /class="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-fg hover:text-fg"/);
    assert.match(open, /class="relative inline-block rotate-90 text-2xl font-bold leading-none"/);
    assert.match(open, /data-testid="assembly-expand-hit"/);
    assert.match(open, /class="absolute -inset-y-2 -inset-x-1"/);
    assert.match(open, /-webkit-text-stroke:0\.6px currentColor/);

    const html = panel(true);
    assert.match(html, /data-testid="assembly-children"/);
    assert.match(html, /COIL-A/);
    assert.match(html, /Coil/);
    assert.match(html, /1 × 3/);
    assert.match(html, /\$40\.00/);
    assert.match(html, /\$120\.00/);
    assert.match(html, /GIFT-1/);
    assert.match(html, /data-testid="assembly-child-supplied"/);
    assert.match(html, /No block yet/);
    assert.match(html, /\$5\.40/);
    assert.equal(assemblyMiscShare(members).dollarShare, 0.4);
    assert.equal(lineOpensAssembly({ partNumber: "DRIVE-PKG", miscBase: null, assemblyPartNumbers: ["DRIVE-PKG"] }), true);
    assert.equal(lineOpensAssembly({ partNumber: "COIL-A", miscBase: null, assemblyPartNumbers: ["DRIVE-PKG"] }), false);
    assert.equal(lineOpensAssembly({ partNumber: "COIL-A", miscBase: 40, assemblyPartNumbers: [] }), true);
  });

  it("leaves the block rate read-only below Chief Estimator", () => {
    const blocked: AssemblyMemberView[] = [
      {
        partId: 1,
        partNumber: "COIL-A",
        description: "Coil",
        memberQty: 1,
        unitCost: 40,
        miscApplies: true,
        supplied: false,
        blockId: 9,
        blockName: "Control Panel",
        blockMode: "shop",
        blockPct: null,
      },
    ];
    const locked = panel(false, blocked);
    assert.match(locked, /Control Panel/);
    assert.match(locked, /4\.5%/);
    assert.match(locked, /data-testid="assembly-block-misc"/);
    assert.match(locked, /disabled=""/);
    assert.match(locked, /Only a Chief Estimator or higher can change the MISC flag/);
    const open = panel(true, blocked);
    assert.equal(open.match(/disabled=""/g)?.length ?? 0, 0);
    assert.match(open, /Changes this block on every draft/);
  });

  it("keeps the parts inside the open section and gates the catalog write", () => {
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const line = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    const scroll = detail.indexOf('data-testid="section-line-scroll"');
    const table = detail.indexOf('data-testid="section-line-table"', scroll);
    assert.ok(scroll > 0 && table > scroll);
    assert.match(line, /const \[open, setOpen\] = useState\(false\)/);
    assert.match(line, /AssemblyChildRows/);
    assert.doesNotMatch(line, /popoverTarget=\{parts/);
    const server = readFileSync(join(root, "src/lib/assembly-expand.ts"), "utf8");
    assert.match(server, /assertCanEditMiscFlag/);
    assert.match(server, /jobEditMiddleware/);
    assert.match(server, /jobViewMiddleware/);
    assert.match(server, /commitAssemblyChildMisc/);
    assert.match(server, /noteChange/);
  });
});

describe("a child MISC flag recomputes drafts only", () => {
  it("changes the draft line and leaves a published line and a job", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const dir = join(root, "migrations");
    try {
      for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await db.exec(`
        insert into parts (user_id, part_number, description, section, unit, unit_cost, is_assembly, misc_applies) values
          ('shop', 'COIL-A', 'Coil', 'Material', 'ea', 40, false, true),
          ('shop', 'COIL-B', 'Second coil', 'Material', 'ea', 60, false, true),
          ('shop', 'GIFT-1', 'Supplied extra', 'Material', 'ea', 500, false, true),
          ('shop', 'DRIVE-PKG', 'Drive package', 'Material', 'ea', 100, true, false);
      `);
      const ids = await q<{ id: number; part_number: string }>(`select id, part_number from parts`);
      const idOf = (part: string) => Number(ids.find((row) => row.part_number === part)?.id);
      await q(
        `insert into assembly_members (user_id, assembly_id, component_id, qty, customer_supplied) values
           ($1, $2, $3, 1, false),
           ($1, $2, $4, 1, false),
           ($1, $2, $5, 1, true)`,
        ["shop", idOf("DRIVE-PKG"), idOf("COIL-A"), idOf("COIL-B"), idOf("GIFT-1")],
      );
      const make = async (number: string, seq: number, status: string) => {
        const row = await q<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status,
             overhead_pct, profit_pct, tax_pct, tax_exempt, misc_pct, bid_state
           ) values ('shop', 2026, $1, $2, 'Package', 'Sample', 'Scope', $3, 0, 0.1, 0.0825, false, 0.045, 'draft')
           returning id`,
          [seq, number, status],
        );
        return Number(row[0]?.id);
      };
      const draftId = await make("E-OPEN", 1, "estimate");
      const heldId = await make("E-HELD", 2, "estimate");
      const jobId = await make("J-COPY", 3, "won");
      await q(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, misc_applies, misc_base
         ) values
           ('shop', $1, 'Material', 'DRIVE-PKG', 'Drive package', 2, 'ea', 100, true, 100),
           ('shop', $2, 'Material', 'DRIVE-PKG', 'Drive package', 2, 'ea', 100, true, 100),
           ('shop', $3, 'Material', 'DRIVE-PKG', 'Drive package', 2, 'ea', 100, true, 100)`,
        [draftId, heldId, jobId],
      );
      await q(`update projects set bid_state = 'published' where id = $1`, [heldId]);
      const names = await assemblyPartNumbers(q, "shop", "shop", draftId);
      assert.deepEqual(names, ["DRIVE-PKG"]);
      const loaded = await readLineAssembly(q, "shop", "DRIVE-PKG");
      assert.equal(loaded.length, 3);
      assert.equal(loaded.filter((row) => row.supplied).length, 1);
      assert.equal(assemblyMiscShare(loaded).text, "2 of 2 parts");
      const draftLine = Number((await q<{ id: number }>(`select id from line_items where project_id = $1`, [draftId]))[0]?.id);
      assert.equal(await childOnLineAssembly(q, "shop", "shop", draftId, draftLine, idOf("COIL-B")), true);
      assert.equal(await childOnLineAssembly(q, "shop", "shop", draftId, draftLine, idOf("DRIVE-PKG")), false);

      const project = {
        overheadPct: 0,
        profitPct: 0.1,
        taxPct: 0.0825,
        taxExempt: false,
        businessPct: 0,
        businessTabs: [] as string[],
        overheadMode: "rate" as const,
        profitMode: "rate" as const,
        businessMode: "rate" as const,
        laborBasis: "percent" as const,
        laborProfitPct: 0.1,
        materialProfitPct: 0.1,
        miscPct: 0.045,
        taxScope: "lines" as const,
        taxMaterial: true,
        taxLabor: false,
      };
      const asLine = (miscBase: number): LineItem => ({
        id: 1,
        projectId: draftId,
        section: "Material",
        partNumber: "DRIVE-PKG",
        description: "Drive package",
        qty: 2,
        unit: "ea",
        unitCost: 100,
        sortOrder: 0,
        miscApplies: true,
        miscBase,
      });
      const before = lineMarkups(project, asLine(100));
      const changed = await commitAssemblyChildMisc(q, {
        shopId: "shop",
        actorId: "chief",
        partId: idOf("COIL-B"),
        applies: false,
      });
      assert.equal(changed.changed, true);
      assert.equal(changed.oldValue, true);
      const audit = await q<{ target: string; old_value: boolean; new_value: boolean }>(
        `select target, old_value, new_value from misc_flag_audit`,
      );
      assert.equal(audit.length, 1);
      assert.equal(audit[0]?.target, "part");
      assert.equal(audit[0]?.old_value, true);
      assert.equal(audit[0]?.new_value, false);
      const lines = await q<{ project_id: number; misc_base: number }>(
        `select project_id, misc_base from line_items`,
      );
      const base = (id: number) => Number(lines.find((row) => Number(row.project_id) === id)?.misc_base);
      assert.equal(base(draftId), 40);
      assert.equal(base(heldId), 100);
      assert.equal(base(jobId), 100);
      const after = lineMarkups(project, asLine(base(draftId)));
      assert.equal(after.misc, 3.6);
      assert.equal(after.mu, 20.36);
      assert.equal(after.total, 223.96);
      assert.ok(after.misc < before.misc);
      assert.ok(after.mu < before.mu);
      assert.ok(after.total < before.total);
      assert.ok(2 * base(draftId) <= 200);
      const held = lineMarkups(project, asLine(base(heldId)));
      assert.equal(held.misc, before.misc);
      assert.equal(held.total, before.total);
    } finally {
      await db.close();
    }
  });
});
