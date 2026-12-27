import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BLOCKED_EXTENSIONS_MAX,
  DEFAULT_BLOCKED_EXTENSIONS,
  fileExtension,
  normalizeBlockedExtensions,
  sniffFileType,
  vaultBlockedExtensions,
  vaultFileProblem,
  vaultNameProblem,
  vaultTypeLabel,
} from "./file-type.ts";

const DWG = Buffer.from("AC1032plan-bytes");
const PDF = Buffer.from("%PDF-1.7\n%plot");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]);
const EXE = Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(40)]);
const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
const STEP = Buffer.from("ISO-10303-21;\nHEADER;");
const DXF = Buffer.from("0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n");
const TEXT = Buffer.from("Panel schedule notes");
const BLOCK = DEFAULT_BLOCKED_EXTENSIONS;

describe("CROK Vault file types", () => {
  it("defaults the blocklist to executables and scripts", () => {
    assert.deepEqual([...DEFAULT_BLOCKED_EXTENSIONS], ["exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "js", "jar", "sh", "dll", "app", "apk"]);
    assert.deepEqual(vaultBlockedExtensions(null), [...DEFAULT_BLOCKED_EXTENSIONS]);
    assert.deepEqual(vaultBlockedExtensions([]), []);
    assert.deepEqual(vaultBlockedExtensions(["EXE", ".bat"]), ["exe", "bat"]);
  });

  it("cleans a typed blocklist", () => {
    assert.deepEqual(normalizeBlockedExtensions(" .EXE, bat;  *.ps1  exe  bad/ext, ,"), ["exe", "bat", "ps1"]);
    assert.equal(normalizeBlockedExtensions(Array.from({ length: 90 }, (_, i) => `x${i}`)).length, BLOCKED_EXTENSIONS_MAX);
    assert.deepEqual(normalizeBlockedExtensions(""), []);
  });

  it("accepts any type whose contents match, including types CROK has no signature for", () => {
    const ok: [string, Buffer][] = [
      ["E-101.dwg", DWG],
      ["E-101.DWG", DWG],
      ["plot.pdf", PDF],
      ["photo.png", PNG],
      ["BOM.xlsx", ZIP],
      ["old.xls", OLE],
      ["Motor.step", STEP],
      ["Motor.stp", STEP],
      ["base.dxf", DXF],
      ["notes.txt", TEXT],
      ["program.L5X", TEXT],
      ["part.sldprt", OLE],
      ["Makefile", TEXT],
    ];
    for (const [name, bytes] of ok) assert.equal(vaultFileProblem(name, bytes, BLOCK), null, name);
  });

  it("rejects contents that do not match the extension", () => {
    assert.match(vaultFileProblem("plan.dwg", EXE, BLOCK) ?? "", /program, not a \.DWG file/);
    assert.match(vaultFileProblem("plan.dwg", PDF, BLOCK) ?? "", /not a real \.DWG/);
    assert.match(vaultFileProblem("sheet.pdf", PNG, BLOCK) ?? "", /not a real \.PDF/);
    assert.match(vaultFileProblem("photo.png", PDF, BLOCK) ?? "", /not a real \.PNG/);
    assert.match(vaultFileProblem("BOM.xlsx", TEXT, BLOCK) ?? "", /not a real \.XLSX/);
    assert.match(vaultFileProblem("base.dxf", TEXT, BLOCK) ?? "", /not a real \.DXF/);
    assert.match(vaultFileProblem("notes.txt", EXE, BLOCK) ?? "", /program/);
    assert.match(vaultFileProblem("readme", ELF, BLOCK) ?? "", /program, not a document/);
    assert.match(vaultFileProblem("notes.txt", Buffer.from("#!/bin/sh\nrm -rf /"), BLOCK) ?? "", /Scripts are blocked/);
    assert.match(vaultFileProblem("empty.dwg", Buffer.alloc(0), BLOCK) ?? "", /empty/);
  });

  it("refuses a blocked extension in any case, and lets a CAD Manager change the list", () => {
    for (const name of ["setup.exe", "SETUP.EXE", "run.bat", "tool.js", "install.ps1", "lib.dll", "app.apk"]) {
      assert.match(vaultFileProblem(name, TEXT, BLOCK) ?? "", /blocked in CROK Vault settings/, name);
      assert.match(vaultNameProblem(name, BLOCK) ?? "", /blocked in CROK Vault settings/, name);
    }
    assert.equal(vaultNameProblem("Motor.step", BLOCK), null);
    assert.match(vaultFileProblem("Motor.step", STEP, ["step"]) ?? "", /\.STEP files are blocked/);
    assert.equal(vaultFileProblem("tool.js", TEXT, []), null);
    assert.equal(vaultFileProblem("setup.exe", EXE, []), null);
    assert.match(vaultFileProblem("plan.dwg", EXE, []) ?? "", /not a real \.DWG/);
    assert.match(vaultFileProblem("notes.txt", EXE, []) ?? "", /program/);
  });

  it("sniffs the signatures it knows and names the type for a file card", () => {
    assert.equal(sniffFileType(DWG), "dwg");
    assert.equal(sniffFileType(PDF), "pdf");
    assert.equal(sniffFileType(EXE), "windows-exe");
    assert.equal(sniffFileType(ZIP), "zip");
    assert.equal(sniffFileType(STEP), "step");
    assert.equal(sniffFileType(TEXT), null);
    assert.equal(fileExtension("a/b/Motor.Step"), "step");
    assert.equal(fileExtension(".hidden"), "");
    assert.equal(vaultTypeLabel("Motor.step"), "STEP");
    assert.equal(vaultTypeLabel("Makefile"), "FILE");
  });
});
