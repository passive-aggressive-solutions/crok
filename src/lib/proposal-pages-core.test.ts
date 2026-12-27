import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { packMeasuredChunks, pageBreaks, pageSlices, splitToHeight, textBreakAt, type PageAtom } from "./proposal-pages-core.ts";

const rows = (n: number, h: number, start = 0) =>
  Array.from({ length: n }, (_, i) => ({ top: start + i * h, bottom: start + (i + 1) * h }));

describe("proposal preview page breaks", () => {
  it("one page when it fits", () => {
    assert.deepEqual(pageBreaks(rows(5, 100), 1000), []);
  });
  it("never splits a row: breaks at the row that would overflow", () => {
    assert.deepEqual(pageBreaks(rows(10, 300), 1000), [900, 1800, 2700]);
  });
  it("a heading glued to the next row moves with it", () => {
    const atoms = [{ top: 0, bottom: 850 }, { top: 850, bottom: 900, glueNext: true }, { top: 900, bottom: 1100 }];
    assert.deepEqual(pageBreaks(atoms, 1000), [850]);
  });
  it("repeated table header shortens the next page", () => {
    const atoms = rows(20, 100).map((a) => ({ ...a, repeatHeader: 50 }));
    // page 1 holds 10 rows; later pages hold 9 because of the 50px header
    assert.deepEqual(pageBreaks(atoms, 1000).slice(0, 2), [1000, 1900]);
  });
  it("plain text splits on line boundaries", () => {
    assert.deepEqual(pageBreaks([{ top: 0, bottom: 2500, splittable: true, lineHeight: 30 }], 1000), [990, 1980]);
  });
  it("a block taller than a page still makes progress", () => {
    assert.deepEqual(pageBreaks([{ top: 0, bottom: 2500 }], 1000), [1000, 2000]);
  });
  it("slices match the break offsets and reserve a repeated header", () => {
    const atoms = rows(20, 100).map((a) => ({ ...a, repeatHeader: 50 }));
    const breaks = pageBreaks(atoms, 1000);
    const slices = pageSlices(atoms, 1000);
    assert.equal(slices[0]?.pageStart, 0);
    assert.equal(slices[0]?.repeatHeader, 0);
    assert.deepEqual(slices.slice(1).map((s) => s.contentStart), breaks);
    assert.equal(slices[1]?.repeatHeader, 50);
    assert.equal(slices[1]?.pageStart, breaks[0] - 50);
    assert.equal(slices[0]?.contentEnd, breaks[0]);
    assert.equal(slices[1]?.contentEnd, breaks[1]);
    assert.equal(slices.at(-1)?.contentEnd, Infinity);
  });
  it("a block that does not fit moves whole and is not left on the previous page", () => {
    const atoms = [
      { top: 0, bottom: 700 },
      { top: 760, bottom: 1500 },
    ];
    const slices = pageSlices(atoms, 1000);
    assert.equal(slices.length, 2);
    assert.equal(slices[0]?.contentStart, 0);
    assert.equal(slices[0]?.contentEnd, 760);
    assert.equal(slices[1]?.contentStart, 760);
    assert.equal(slices[1]?.contentEnd, Infinity);
    for (let i = 0; i < slices.length - 1; i++) {
      assert.equal(slices[i]?.contentEnd, slices[i + 1]?.contentStart);
      assert.ok((slices[i]?.contentStart ?? 0) < (slices[i]?.contentEnd ?? 0));
    }
  });
  it("split text abuts the next page instead of repeating", () => {
    const slices = pageSlices([{ top: 0, bottom: 2500, splittable: true, lineHeight: 30 }], 1000);
    assert.equal(slices[0]?.contentEnd, slices[1]?.contentStart);
    assert.equal(slices[1]?.contentEnd, slices[2]?.contentStart);
    assert.equal(slices[0]?.contentEnd, 990);
  });

  it("a row taller than the sheet does not emit a stack of blank pages", () => {
    const pageH = 968;
    const atoms = syntheticProposalAtoms(pageH);
    const breaks = pageBreaks(atoms, pageH);
    const slices = pageSlices(atoms, pageH);
    assert.ok(breaks.length < 80, `breaks ${breaks.length}`);
    assert.equal(slices.length, breaks.length + 1);
    assert.ok(slices.length > 12, `pages ${slices.length}`);
    assert.ok(slices.length < 80, `pages ${slices.length}`);
    for (let i = 1; i < breaks.length; i++) assert.ok(breaks[i]! > breaks[i - 1]!, `break ${i}`);
    const end = atoms.at(-1)?.bottom ?? 0;
    for (const slice of slices) {
      const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : end;
      assert.ok(stop > slice.contentStart, `blank ${slice.contentStart}..${slice.contentEnd}`);
    }
    const tall = atoms.find((atom) => atom.bottom - atom.top > pageH);
    assert.ok(tall);
    const covering = slices.filter((slice) => {
      const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : end;
      return slice.contentStart < tall.bottom && stop > tall.top;
    });
    assert.ok(covering.length >= 3, `tall row covers ${covering.length} pages`);
  });
});

/** 15 sections, 40 lines, one description taller than a Letter sheet. */
function syntheticProposalAtoms(pageH: number): PageAtom[] {
  const atoms: PageAtom[] = [];
  let y = 0;
  const push = (height: number, extra: Partial<(typeof atoms)[number]> = {}) => {
    atoms.push({ top: y, bottom: y + height, ...extra });
    y += height;
  };
  push(180);
  push(72);
  push(48);
  const header = 32;
  for (let section = 0; section < 15; section++) {
    push(26, { glueNext: true, repeatHeader: header });
    for (let line = 0; line < 40; line++) {
      const tall = section === 4 && line === 0;
      push(tall ? pageH * 2 + 500 : 36, { repeatHeader: header });
    }
    push(22, { repeatHeader: header });
  }
  push(200);
  push(90);
  push(240);
  return atoms;
}

describe("a long description breaks on measured lines", () => {
  it("covers a three-page description once, on whole lines, clear of the header and the page bottom", () => {
    const lh = 18;
    const origin = 40;
    const lineCount = 90;
    const textEnd = origin + lineCount * lh;
    const pageH = 320;
    const header = 28;
    const atom: PageAtom = {
      top: 24,
      bottom: textEnd + 6,
      splittable: true,
      lineHeight: lh,
      lineOrigin: origin,
      repeatHeader: header,
    };
    const slices = pageSlices([{ top: 0, bottom: 24 }, atom], pageH);
    const spans = slices
      .map((slice) => {
        const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : textEnd;
        return [Math.max(slice.contentStart, origin), Math.min(stop, textEnd)] as const;
      })
      .filter(([start, stop]) => stop > start);
    assert.equal(spans[0]?.[0], origin);
    assert.equal(spans.at(-1)?.[1], textEnd);
    assert.ok(spans.length >= 3, `pages of text ${spans.length}`);
    for (let i = 1; i < spans.length; i += 1) assert.equal(spans[i]?.[0], spans[i - 1]?.[1]);
    for (const slice of slices) {
      const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : textEnd;
      assert.ok(stop <= slice.pageStart + pageH + 0.01, "text runs into the footer");
      if (slice.repeatHeader > 0 && slice.contentStart > origin && slice.contentStart < textEnd) {
        assert.ok(slice.contentStart >= slice.pageStart + slice.repeatHeader - 0.01, "text starts under the header");
        assert.equal((slice.contentStart - origin) % lh, 0);
      }
    }
    const limit = 300;
    assert.equal(textBreakAt(atom, limit, 0), origin + Math.floor((limit - origin) / lh) * lh);
  });

  it("a note that does not fit under the repeated header breaks on a line", () => {
    const pageH = 900;
    const header = 40;
    const lh = 18;
    const origin = 20;
    const count = 50;
    const atom: PageAtom = {
      top: 0,
      bottom: origin + count * lh,
      splittable: true,
      lineHeight: lh,
      lineOrigin: origin,
      repeatHeader: header,
    };
    const slices = pageSlices([atom], pageH);
    assert.ok(slices.length > 1);
    for (const slice of slices) {
      if (slice.contentStart === 0) continue;
      assert.equal((slice.contentStart - origin) % lh, 0, `cut at ${slice.contentStart}`);
      const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : atom.bottom;
      if (stop < atom.bottom) assert.equal((stop - origin) % lh, 0, `end ${stop}`);
      assert.ok(stop <= slice.pageStart + pageH + 0.01);
      if (slice.repeatHeader > 0) assert.ok(slice.contentStart >= slice.pageStart + slice.repeatHeader - 0.01);
    }
  });

  it("a note that fits on the next sheet still fills the sheet it started", () => {
    const note = { top: 400, bottom: 1200, splittable: true, lineHeight: 20, lineOrigin: 400 };
    const slices = pageSlices([{ top: 0, bottom: 400 }, note], 1000);
    assert.ok((slices[0]?.contentEnd ?? 0) > 400, "the note was pushed whole");
    assert.ok((slices[0]?.contentEnd ?? 0) <= 1000);
    assert.equal(((slices[0]?.contentEnd ?? 0) - 400) % 20, 0);
  });

  it("keeps an acceptance block whole and moves it when it does not fit", () => {
    const fits = pageSlices(
      [
        { top: 0, bottom: 400 },
        { top: 420, bottom: 860, keepWhole: true },
      ],
      900,
    );
    assert.equal(fits.length, 1);
    assert.equal(fits[0]?.contentEnd, Infinity);
    const moved = pageSlices(
      [
        { top: 0, bottom: 700 },
        { top: 720, bottom: 1300, keepWhole: true },
      ],
      900,
    );
    assert.equal(moved.length, 2);
    assert.equal(moved[0]?.contentEnd, 720);
    assert.equal(moved[1]?.contentStart, 720);
    assert.equal(moved[1]?.contentEnd, Infinity);
    const interior = moved.some((slice) => slice.contentStart > 720 && slice.contentStart < 1300);
    assert.equal(interior, false);
  });

  it("a later section starts on a new page while the previous page still has room", () => {
    const atoms = [
      { top: 0, bottom: 200 },
      { top: 200, bottom: 480, breakBefore: true },
      { top: 480, bottom: 600 },
    ];
    assert.deepEqual(pageBreaks(atoms, 1000), [200]);
    const slices = pageSlices(atoms, 1000);
    assert.equal(slices.length, 2);
    assert.equal(slices[0]?.contentEnd, 200);
    assert.equal(slices[1]?.contentStart, 200);
    assert.equal(slices[1]?.contentEnd, Infinity);
  });

  it("a summary block that fits on a sheet moves whole", () => {
    const slices = pageSlices(
      [
        { top: 0, bottom: 860 },
        { top: 860, bottom: 1160 },
      ],
      1000,
    );
    assert.equal(slices.length, 2);
    assert.equal(slices[0]?.contentEnd, 860);
    assert.equal(slices[1]?.contentStart, 860);
    assert.equal(slices[1]?.contentEnd, Infinity);
  });

  it("a page-limit cut inside a heading moves back to the heading", () => {
    const heading = { top: 190, bottom: 230 };
    const slices = pageSlices([{ top: 0, bottom: 500, guards: [heading] }], 200);
    for (const slice of slices) {
      assert.ok(!(slice.contentStart > heading.top + 0.5 && slice.contentStart < heading.bottom - 0.5), `start ${slice.contentStart}`);
      const end = Number.isFinite(slice.contentEnd) ? slice.contentEnd : 500;
      assert.ok(!(end > heading.top + 0.5 && end < heading.bottom - 0.5), `end ${end}`);
    }
  });

  it("a heading guard moves the break to the heading instead of cutting it", () => {
    const heading = { top: 180, bottom: 220 };
    const slices = pageSlices(
      [
        { top: 0, bottom: 180 },
        { top: 180, bottom: 260, splittable: true, lineTops: [180, 200, 220, 240], lineHeight: 20, guards: [heading] },
      ],
      200,
    );
    for (const slice of slices) {
      const edge = slice.contentStart;
      assert.ok(!(edge > heading.top + 0.5 && edge < heading.bottom - 0.5), `cut ${edge} enters the heading`);
    }
    assert.equal(slices[0]?.contentEnd, heading.top);
  });

  it("a part row kept whole is not split across the sheet", () => {
    const row = { top: 170, bottom: 230 };
    const slices = pageSlices(
      [
        { top: 0, bottom: 170, repeatHeader: 24 },
        { ...row, keepWhole: true, repeatHeader: 24, guards: [row] },
      ],
      200,
    );
    assert.equal(slices[0]?.contentEnd, row.top);
    assert.equal(slices[1]?.contentStart, row.top);
    for (const slice of slices) {
      assert.ok(!(slice.contentStart > row.top + 0.5 && slice.contentStart < row.bottom - 0.5));
    }
  });

  it("breaks on measured line tops when the step is not constant", () => {
    const atom: PageAtom = {
      top: 0,
      bottom: 90,
      splittable: true,
      lineTops: [10, 28, 46, 70],
      lineHeight: 18,
      repeatHeader: 0,
    };
    assert.equal(textBreakAt(atom, 50, 0), 46);
    assert.equal(textBreakAt(atom, 75, 0), 70);
    const slices = pageSlices([atom], 60);
    const starts = slices.map((slice) => slice.contentStart);
    for (const start of starts) {
      if (start === 0) continue;
      assert.ok(atom.lineTops?.includes(start), `break ${start} is not a line top`);
    }
  });
});

function leadLines(start: number, count: number, step = 20): number[] {
  return Array.from({ length: count }, (_, i) => start + i * step);
}

describe("a section block under the cover", () => {
  it("stays one piece when the block fits on the sheet", () => {
    const lineTops = leadLines(240, 10);
    const slices = pageSlices(
      [
        { top: 0, bottom: 180 },
        { top: 180, bottom: 220, glueNext: true },
        {
          top: 220,
          bottom: 700,
          keepWhole: true,
          lineTops,
          lineHeight: 20,
          guards: [{ top: 220, bottom: 260 }, { top: 640, bottom: 700 }],
        },
      ],
      1000,
    );
    assert.equal(slices.length, 1);
    assert.equal(slices[0]?.contentStart, 0);
    assert.equal(slices[0]?.contentEnd, Infinity);
  });

  it("splits on a description line when the heading and three lines fit", () => {
    const pageH = 1000;
    const lineTops = leadLines(320, 39);
    const headerTop = 1100;
    const heading = { top: 260, bottom: 300 };
    const row = { top: 1130, bottom: 1200 };
    const slices = pageSlices(
      [
        { top: 0, bottom: 200 },
        { top: 210, bottom: 250, glueNext: true },
        {
          top: 260,
          bottom: row.bottom,
          keepWhole: true,
          lineTops,
          lineHeight: 20,
          guards: [heading, row],
        },
      ],
      pageH,
    );
    assert.ok(slices.length >= 2);
    const end = slices[0]?.contentEnd ?? 0;
    assert.equal(slices[0]?.contentStart, 0);
    assert.ok(end > 250, "the schedule heading moved off the cover");
    assert.ok(lineTops.includes(end), `break ${end} is not a description line`);
    assert.ok(end >= lineTops[3]!, `fewer than three lines stayed (${end})`);
    assert.ok(end <= headerTop, `break ${end} falls after the column header`);
    assert.equal(slices[1]?.contentStart, end);
    const tail = slices.find((slice) => slice.contentStart <= end + 0.5 && (slice.contentEnd ?? Infinity) >= row.bottom - 0.5);
    assert.ok(tail, "the tail, column header, and first row are not on one sheet");
    for (const slice of slices) {
      assert.ok(!(slice.contentStart > end + 0.5 && slice.contentStart < row.bottom - 0.5));
      assert.ok(!(slice.contentStart > heading.top + 0.5 && slice.contentStart < heading.bottom - 0.5));
      const stop = Number.isFinite(slice.contentEnd) ? slice.contentEnd : row.bottom;
      assert.ok(!(stop > heading.top + 0.5 && stop < heading.bottom - 0.5));
      assert.ok(!(stop > row.top + 0.5 && stop < row.bottom - 0.5));
    }
  });

  it("moves the block whole when fewer than three description lines fit", () => {
    const lineTops = leadLines(960, 20);
    const slices = pageSlices(
      [
        { top: 0, bottom: 860 },
        { top: 880, bottom: 920, glueNext: true },
        {
          top: 930,
          bottom: 1700,
          keepWhole: true,
          lineTops,
          lineHeight: 20,
          guards: [{ top: 930, bottom: 960 }, { top: 1600, bottom: 1700 }],
        },
      ],
      1000,
    );
    assert.equal(slices.length, 2);
    assert.equal(slices[0]?.contentEnd, 880);
    assert.equal(slices[1]?.contentStart, 880);
    assert.equal(slices[1]?.contentEnd, Infinity);
    const interior = slices.some((slice) => slice.contentStart > 880 && slice.contentStart < 1700);
    assert.equal(interior, false);
  });

  it("still splits a block taller than a sheet on measured lines", () => {
    const pageH = 1000;
    const lineTops = leadLines(40, 80);
    const heading = { top: 0, bottom: 36 };
    const atom: PageAtom = {
      top: 0,
      bottom: 1800,
      keepWhole: true,
      lineTops,
      lineHeight: 20,
      guards: [heading],
    };
    const slices = pageSlices([atom], pageH);
    const open = pageSlices([{ ...atom, keepWhole: false, splittable: true }], pageH);
    assert.ok(slices.length >= 2);
    assert.deepEqual(
      slices.map((slice) => slice.contentStart),
      open.map((slice) => slice.contentStart),
    );
    for (const start of slices.slice(1).map((slice) => slice.contentStart)) {
      assert.ok(lineTops.includes(start), `break ${start} is not a line`);
      assert.ok(!(start > heading.top + 0.5 && start < heading.bottom - 0.5));
    }
    const mid = pageSlices(
      [
        { top: 0, bottom: 200 },
        { top: 200, bottom: 2200, keepWhole: true, lineTops: leadLines(240, 80), lineHeight: 20 },
      ],
      pageH,
    );
    assert.equal(mid.length, 2);
    assert.equal(mid[0]?.contentEnd, 200);
    assert.equal(mid[1]?.contentStart, 200);
    assert.equal(mid[1]?.contentEnd, Infinity);
  });
});

describe("terms column chunks", () => {
  it("packs paragraphs without exceeding the measured height", () => {
    const heightOf = (t: string) => t.length;
    const chunks = packMeasuredChunks(["12345", "12345", "12345"], 12, 12, heightOf);
    assert.deepEqual(chunks, ["12345\n\n12345", "12345"]);
    for (const chunk of chunks) assert.ok(heightOf(chunk) <= 12);
  });
  it("gives the first chunk less room than a later sheet", () => {
    const heightOf = (t: string) => t.length;
    const chunks = packMeasuredChunks(["aaaa", "bbbb", "cccc"], 4, 10, heightOf);
    assert.equal(chunks[0], "aaaa");
    assert.ok(chunks.slice(1).every((chunk) => heightOf(chunk) <= 10));
    assert.equal(chunks.join("\n\n"), "aaaa\n\nbbbb\n\ncccc");
  });
  it("splits a paragraph that is taller than a sheet on line boundaries", () => {
    const heightOf = (t: string) => t.length;
    assert.deepEqual(splitToHeight("ab\ncd\nef", 2, heightOf), ["ab", "cd", "ef"]);
    const chunks = packMeasuredChunks(["ab\ncd\nef"], 2, 5, heightOf);
    assert.deepEqual(chunks, ["ab", "cd", "ef"]);
  });
});
