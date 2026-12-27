import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { stripWrappingQuotes } from "./imported-quotes.ts";

describe("wrapping quotes from a sheet cell", () => {
  it("strips one wrapping pair and keeps an inch mark", () => {
    assert.equal(
      stripWrappingQuotes('"VL-B107 panel per the layout and location"'),
      "VL-B107 panel per the layout and location",
    );
    assert.equal(
      stripWrappingQuotes('"Set the box 1\'-7" from the wall"'),
      'Set the box 1\'-7" from the wall',
    );
    assert.equal(stripWrappingQuotes('Set the box 1\'-7" from the wall'), 'Set the box 1\'-7" from the wall');
    assert.equal(stripWrappingQuotes("1'-7\""), "1'-7\"");
  });

  it("strips a closing quote before the next paragraph and unescapes doubled quotes", () => {
    assert.equal(
      stripWrappingQuotes('"VL-B107 panel per the layout and location"\n\nThe conduit stays 1\'-7" off the door.'),
      'VL-B107 panel per the layout and location\n\nThe conduit stays 1\'-7" off the door.',
    );
    assert.equal(
      stripWrappingQuotes('"VL-B107 panel per the layout and location"\n"Second paragraph about the gear."'),
      "VL-B107 panel per the layout and location\nSecond paragraph about the gear.",
    );
    assert.equal(stripWrappingQuotes('"He said ""hello"""'), 'He said "hello"');
  });

  it("strips a quote pair that spans paragraphs and a stray closing quote", () => {
    assert.equal(
      stripWrappingQuotes(
        '"PART-123 programming notes\nInstall the gear per the sample revision"\n\nThe panel stays on the current version."',
      ),
      "PART-123 programming notes\nInstall the gear per the sample revision\n\nThe panel stays on the current version.",
    );
    assert.equal(
      stripWrappingQuotes('"PART-123 notes\n\nKeep the current drawing."'),
      "PART-123 notes\n\nKeep the current drawing.",
    );
    assert.equal(stripWrappingQuotes('The run is 2" pipe and 1\'-7" long'), 'The run is 2" pipe and 1\'-7" long');
    assert.equal(stripWrappingQuotes('See the "north" wall'), 'See the "north" wall');
  });

  it("leaves a sentence that merely contains a quote", () => {
    assert.equal(stripWrappingQuotes('See the "north" wall'), 'See the "north" wall');
    assert.equal(stripWrappingQuotes(""), "");
  });

  it("sheet import and note save both use the same strip", () => {
    const book = readFileSync(join(import.meta.dirname, "estimating-workbook-core.ts"), "utf8");
    const list = book.slice(book.indexOf("function readList"), book.indexOf("function modeDate"));
    assert.match(list, /stripWrappingQuotes\(asText\(sheet\.cell\(r, c\.description\)\)\)/);
    assert.match(book, /stripWrappingQuotes\(asText\(sheet\.cell\(r, colIndex\("AE"\)\)\)\)/);
    const sections = readFileSync(join(import.meta.dirname, "estimate-sections.ts"), "utf8");
    const save = sections.slice(sections.indexOf("export const saveSectionDescription"), sections.indexOf("export const saveSectionProposalNotes"));
    assert.match(save, /stripWrappingQuotes\(data\.description\)/);
    const notes = readFileSync(join(import.meta.dirname, "note-images.ts"), "utf8");
    const line = notes.slice(notes.indexOf("export const saveLineNotes"), notes.indexOf("export const moveLineNoteToSection"));
    assert.match(line, /stripWrappingQuotes\(data\.notes\)/);
  });
});
