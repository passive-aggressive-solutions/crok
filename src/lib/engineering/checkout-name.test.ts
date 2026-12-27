import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  checkInConfirm,
  checkInSizeError,
  checkInTypeError,
  contentDispositionAttachment,
  filenameFromDisposition,
  foreignDrawingNumber,
  nextRevisionLabel,
  vaultDownloadName,
  vaultDownloadPath,
} from "./checkout-name.ts";

describe("vault download name", () => {
  it("names a check-out from the vault number and revision, not the upload name", () => {
    assert.equal(
      vaultDownloadName({ drawingNumber: "DWG-0001", revisionLabel: "B", originalFilename: "JOB-10021.dwg" }),
      "DWG-0001_B.dwg",
    );
    assert.equal(
      vaultDownloadName({ drawingNumber: "DWG-0001", revisionLabel: "B", originalFilename: "JOB-10021_B.dwg" }),
      "DWG-0001_B.dwg",
    );
    assert.equal(
      vaultDownloadName({ drawingNumber: "DWG-0001", revisionLabel: "B", originalFilename: "JOB-10021.dwg", plot: true }),
      "DWG-0001_B.pdf",
    );
    const header = contentDispositionAttachment("DWG-0001_B.dwg");
    assert.match(header, /^attachment; filename="DWG-0001_B\.dwg"/);
    assert.equal(filenameFromDisposition(header), "DWG-0001_B.dwg");
    assert.equal(vaultDownloadPath("12", "34", false), "/api/drawing-file?drawingId=12&revisionId=34");
  });

  it("bumps a letter or a number and leaves a free-text label", () => {
    assert.equal(nextRevisionLabel("B"), "C");
    assert.equal(nextRevisionLabel("Z"), "AA");
    assert.equal(nextRevisionLabel("09"), "10");
    assert.equal(nextRevisionLabel(""), "A");
    assert.equal(nextRevisionLabel("Issued"), "Issued");
  });
});

describe("check-in name rules", () => {
  it("asks when the file looks like a different vault number and stays quiet for this drawing", () => {
    assert.equal(foreignDrawingNumber("JOB-10021_B.dwg", "DWG-0001", ["DWG-0001"]), "JOB-10021");
    assert.equal(foreignDrawingNumber("DWG-0002.dwg", "DWG-0001", ["DWG-0001", "DWG-0002"]), "DWG-0002");
    assert.equal(foreignDrawingNumber("DWG-0001_B.dwg", "DWG-0001", ["DWG-0001"]), null);
    assert.equal(foreignDrawingNumber("notes-from-the-field.dwg", "DWG-0001", ["DWG-0001"]), null);
    assert.equal(
      checkInConfirm("JOB-10021_B.dwg", "DWG-0001", "B"),
      "This file is named JOB-10021_B.dwg; check it in as DWG-0001 Rev B?",
    );
  });

  it("says who does not hold the checkout, the wrong type, and the size in words", () => {
    assert.equal(checkInTypeError("sheet.pdf", "dwg", "DWG-0001"), "That file is a PDF. DWG-0001 is a DWG. Check in a DWG file.");
    assert.equal(checkInTypeError("plan.dwg", "dwg", "DWG-0001"), null);
    assert.equal(checkInTypeError("plan.png", "image", "SK-2"), null);
    assert.equal(checkInTypeError("Motor-v2.step", "other", "PRT-0001", "Motor.step"), null);
    assert.equal(
      checkInTypeError("Motor.xlsx", "other", "PRT-0001", "Motor.step"),
      "That file is a XLSX. PRT-0001 is a STEP file. Check in a STEP file.",
    );
    assert.equal(checkInTypeError("anything.bin", "other", "PRT-0002", "README"), null);
    assert.equal(checkInSizeError(0, 100), "That file is empty.");
    assert.equal(checkInSizeError(101, 100), "That file is over the vault size limit of 100 bytes.");
    assert.equal(checkInSizeError(50, 100), null);
  });
});

describe("check-in screen", () => {
  it("confirms a foreign name in the pane dialog and downloads through Content-Disposition", () => {
    const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");
    const files = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
    const route = readFileSync(new URL("../../routes/api/drawing-file.ts", import.meta.url), "utf8");
    assert.match(desk, /checkInConfirm\(/);
    assert.match(desk, /foreignDrawingNumber\(/);
    assert.match(desk, /data-testid="check-in-confirm"/);
    assert.match(desk, /data-testid="check-in-error"/);
    assert.match(desk, /role="alert"/);
    assert.match(desk, /saveVaultDownload\(/);
    assert.match(files, /saveVaultDownload\(/);
    assert.match(route, /authorizeRoute\(/);
    assert.match(route, /content-disposition": disposition/);
    assert.doesNotMatch(route, /original_filename/);
    assert.doesNotMatch(route, /searchParams\.get\("filename"\)/);
  });
});
