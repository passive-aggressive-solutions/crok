import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clamdSocketAllowed, instreamFrames, parseClamdReply } from "./clamd-core.ts";

describe("clamd INSTREAM", () => {
  it("frames chunks with big-endian lengths and a zero terminator", () => {
    const f = instreamFrames(Buffer.from("abcde"), 2);
    assert.equal(f[0].toString(), "zINSTREAM\0");
    const lens = f.slice(1).filter((_, i) => i % 2 === 0).map((b) => b.readUInt32BE(0));
    assert.deepEqual(lens, [2, 2, 1, 0]);
    assert.equal(Buffer.concat([f[2], f[4], f[6]]).toString(), "abcde");
  });
  it("empty file is just the command and terminator", () => {
    const f = instreamFrames(Buffer.alloc(0));
    assert.equal(f.length, 2);
    assert.equal(f[1].readUInt32BE(0), 0);
  });
  it("parses replies", () => {
    assert.equal(parseClamdReply("stream: OK\0"), "clean");
    assert.equal(parseClamdReply("stream: Eicar-Test-Signature FOUND\0"), "infected");
    assert.equal(parseClamdReply("INSTREAM size limit exceeded. ERROR\0"), "error");
    assert.equal(parseClamdReply(""), "error");
  });
  it("only accepts absolute socket paths", () => {
    assert.equal(clamdSocketAllowed("/run/clamav/clamd.ctl"), true);
    assert.equal(clamdSocketAllowed("clamd.ctl"), false);
    assert.equal(clamdSocketAllowed(undefined), false);
    assert.equal(clamdSocketAllowed("/x\n"), false);
  });
});
