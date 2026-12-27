import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FileScanError } from "./file-scan.ts";
import { publicReadFailure, readFailureDetail, readFailureLine, readFailureRef, uploadFailureText } from "./estimating-read-log.ts";

describe("estimating read failure log", () => {
  it("puts the same ref on the screen and in the journal line", () => {
    const ref = readFailureRef();
    assert.match(ref, /^[0-9a-f]{8}$/);
    const shown = publicReadFailure("Could not read that workbook.", ref);
    assert.equal(shown, `Could not read that workbook. Ref ${ref}.`);
    const err = new Error("Cannot read properties of undefined (reading 'toUpperCase')");
    err.name = "TypeError";
    const detail = readFailureDetail(err);
    const line = readFailureLine({
      ref,
      phase: "read",
      ext: "xlsx",
      bytes: 58_000_000,
      chunks: 49,
      elapsedMs: 120_012,
      sheetsDone: 40,
      name: detail.name,
      message: detail.message,
      stack: detail.stack,
      userId: "user-1",
      companyId: "shop-1",
    });
    assert.match(line, new RegExp(`ref=${ref}`));
    assert.match(line, /phase=read/);
    assert.match(line, /ext=xlsx/);
    assert.match(line, /bytes=58000000/);
    assert.match(line, /chunks=49/);
    assert.match(line, /sheets=40/);
    assert.match(line, /name=TypeError/);
    assert.match(line, /user=user-1/);
    assert.match(line, /company=shop-1/);
    assert.equal(line.includes("SECRET"), false);
    assert.equal(line.includes("\n"), false);
  });

  it("shows a virus-scan timeout or a refused scanner, with the ref", () => {
    const ref = "ab12cd34";
    const timed = new FileScanError("timeout", "Virus scan timed out. Try again.");
    assert.equal(timed.name, "FileScanTimeout");
    assert.equal(timed.code, "FileScanTimeout");
    const shown = publicReadFailure(uploadFailureText(timed), ref);
    assert.equal(shown, `Virus scan timed out. Try again. Ref ${ref}.`);
    const down = new FileScanError("unavailable", "Virus scanner unavailable, try again");
    assert.equal(publicReadFailure(uploadFailureText(down), ref), `Virus scanner unavailable, try again Ref ${ref}.`);
    assert.equal(uploadFailureText(new Error("socket hang up")), "Could not read that workbook.");
  });
});
