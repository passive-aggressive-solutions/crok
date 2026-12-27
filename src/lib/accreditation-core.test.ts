import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCRED_MAX_BYTES,
  accredClientError,
  accredLogoUrl,
  byteaToBuffer,
  canManageAccred,
  cleanAccredName,
  moveInOrder,
  parseLogoIds,
  resolveEstimateAccred,
  sniffImageType,
  validateAccredUpload,
  type AccredLogo,
} from "./accreditation-core.ts";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const logo = (id: number, sortOrder: number, isDefault: boolean): AccredLogo => ({
  id,
  name: `L${id}`,
  src: `data:image/png;base64,x${id}`,
  sortOrder,
  isDefault,
});
const LIB = [logo(1, 2, true), logo(2, 0, false), logo(3, 1, true)];

describe("accreditation upload validation", () => {
  it("accepts PNG, JPG and WebP by their bytes", () => {
    assert.equal(sniffImageType(png), "image/png");
    assert.equal(sniffImageType(jpg), "image/jpeg");
    assert.equal(validateAccredUpload(webp), "image/webp");
  });
  it("refuses SVG, text and empty files", () => {
    assert.throws(() => validateAccredUpload(svg), /PNG, JPG/);
    assert.throws(() => validateAccredUpload(new TextEncoder().encode("hello")), /PNG, JPG/);
    assert.throws(() => validateAccredUpload(new Uint8Array()), /empty/);
  });
  it("limit is 8 MB off the hosted cap: exactly the cap passes, one byte more is refused", () => {
    assert.equal(ACCRED_MAX_BYTES, 8 * 1024 * 1024);
    const ok = new Uint8Array(ACCRED_MAX_BYTES);
    ok.set(png);
    assert.equal(validateAccredUpload(ok), "image/png");
    const big = new Uint8Array(ACCRED_MAX_BYTES + 1);
    big.set(png);
    assert.throws(() => validateAccredUpload(big), /over 8 MB/);
  });
  it("client check matches the server limit", () => {
    assert.equal(accredClientError({ size: ACCRED_MAX_BYTES, type: "image/png" }), null);
    assert.match(accredClientError({ size: ACCRED_MAX_BYTES + 1, type: "image/png" }) ?? "", /over 8 MB/);
    assert.match(accredClientError({ size: 10, type: "image/svg+xml" }) ?? "", /PNG, JPG/);
  });
  it("the upload cap is 8 MB", async () => {
    const { uploadMaxBytes } = await import("./upload-limit.ts");
    assert.equal(uploadMaxBytes(), 8 * 1024 * 1024);
  });
  it("library responses link to logos instead of inlining base64", () => {
    const src = readFileSync(join(import.meta.dirname, "accreditation.ts"), "utf8");
    assert.doesNotMatch(src, /toString\("base64"\)/);
    assert.equal(accredLogoUrl(7, "abc"), "/api/accred-logo?id=7&v=abc");
  });
  it("cleans names", () => {
    assert.equal(cleanAccredName("../ISO 9001.png"), "..ISO 9001");
    assert.equal(cleanAccredName("   "), "Accreditation");
    assert.equal(cleanAccredName("x".repeat(200)).length, 80);
  });
});

describe("who manages the library", () => {
  const base = { isOwner: false, isDeveloper: false, role: "estimator", access: { estimate: "edit" } };
  it("owner, developer, and estimate admin can", () => {
    assert.ok(canManageAccred({ ...base, isOwner: true }));
    assert.ok(canManageAccred({ ...base, isDeveloper: true }));
    assert.ok(canManageAccred({ ...base, role: "owner" }));
    assert.ok(canManageAccred({ ...base, role: "developer" }));
    assert.ok(canManageAccred({ ...base, access: { estimate: "admin" } }));
    assert.ok(canManageAccred({ ...base, role: "admin", access: { estimate: "admin" } }));
  });
  it("estimators, viewers, the admin role at edit, and chief estimators cannot", () => {
    assert.equal(canManageAccred(base), false);
    assert.equal(canManageAccred({ ...base, role: "admin" }), false);
    assert.equal(canManageAccred({ ...base, role: "admin", access: { estimate: "edit" } }), false);
    assert.equal(canManageAccred({ ...base, role: "viewer", access: { estimate: "view" } }), false);
    assert.equal(canManageAccred({ ...base, role: "chief_estimator" }), false);
  });
  it("every library write on the server checks the role", () => {
    const src = readFileSync(join(import.meta.dirname, "accreditation.ts"), "utf8");
    for (const fn of ["uploadAccreditation", "renameAccreditation", "moveAccreditation", "deleteAccreditation", "setAccreditationDefaults"]) {
      const start = src.indexOf(`export const ${fn}`);
      assert.ok(start >= 0, fn);
      const body = src.slice(start, src.indexOf("export const", start + 10) >>> 0 || undefined);
      assert.match(body, /await assertManager\(context\.userId\)/, `${fn} must call assertManager`);
    }
  });
});

describe("ordering", () => {
  it("moves up and down and stops at the ends", () => {
    assert.deepEqual(moveInOrder([1, 2, 3], 2, "up"), [2, 1, 3]);
    assert.deepEqual(moveInOrder([1, 2, 3], 2, "down"), [1, 3, 2]);
    assert.deepEqual(moveInOrder([1, 2, 3], 1, "up"), [1, 2, 3]);
    assert.deepEqual(moveInOrder([1, 2, 3], 9, "down"), [1, 2, 3]);
  });
});

describe("per-estimate logos", () => {
  it("a new estimate uses the admin defaults in library order", () => {
    const r = resolveEstimateAccred(LIB, { placement: "footer" }, { logoIds: null, placement: null });
    assert.deepEqual(r.logos.map((l) => l.id), [3, 1]);
    assert.equal(r.placement, "footer");
    assert.equal(r.usingDefaults, true);
  });
  it("an estimate can toggle logos and change placement", () => {
    const r = resolveEstimateAccred(LIB, { placement: "footer" }, { logoIds: [1, 2], placement: "header" });
    assert.deepEqual(r.logos.map((l) => l.id), [2, 1]);
    assert.equal(r.placement, "header");
    assert.equal(r.usingDefaults, false);
  });
  it("an empty pick list prints no logos", () => {
    assert.equal(resolveEstimateAccred(LIB, { placement: "footer" }, { logoIds: [], placement: null }).logos.length, 0);
  });
  it("deleted logos drop off quietly", () => {
    const r = resolveEstimateAccred(LIB, { placement: "header" }, { logoIds: [99, 3], placement: null });
    assert.deepEqual(r.logos.map((l) => l.id), [3]);
    assert.equal(r.placement, "header");
  });
  it("reset (both null) follows later default changes", () => {
    const changed = LIB.map((l) => ({ ...l, isDefault: l.id === 2 }));
    const r = resolveEstimateAccred(changed, { placement: "header" }, { logoIds: null, placement: null });
    assert.deepEqual(r.logos.map((l) => l.id), [2]);
    assert.equal(r.placement, "header");
  });
  it("reads stored id lists safely", () => {
    assert.equal(parseLogoIds(null), null);
    assert.equal(parseLogoIds("not json"), null);
    assert.deepEqual(parseLogoIds("[3,3,1,-2,\"x\"]"), [3, 1]);
    assert.deepEqual(parseLogoIds("[]"), []);
  });
});

describe("logo bytes live in the database, not on disk", () => {
  it("reads bytea in every driver shape", () => {
    assert.deepEqual(byteaToBuffer(Buffer.from([1, 2]))?.toJSON().data, [1, 2]);
    assert.deepEqual(byteaToBuffer(new Uint8Array([3]))?.toJSON().data, [3]);
    assert.deepEqual(byteaToBuffer("\\x0aff")?.toJSON().data, [10, 255]);
    assert.deepEqual(byteaToBuffer({ type: "Buffer", data: [4] })?.toJSON().data, [4]);
    assert.equal(byteaToBuffer(null), null);
  });
  it("upload paths never create folders or write files", () => {
    for (const f of ["accreditation.ts", "logos.ts"]) {
      const src = readFileSync(join(import.meta.dirname, f), "utf8");
      assert.doesNotMatch(src, /\bmkdir\b|\bwriteFile\b|\bunlink\b/, f);
      assert.doesNotMatch(src, /alter\s+table|create\s+table/i, f);
    }
    const panel = readFileSync(join(import.meta.dirname, "..", "components", "accreditation-panel.tsx"), "utf8");
    assert.match(panel, /className="accred-name h-8 min-w-0"/);
    assert.match(panel, /settings-note/);
    assert.doesNotMatch(panel, /max-w-\[14rem\]/);
    assert.doesNotMatch(panel, /overflow-y-auto|overflow-auto/);
    const mig = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0060_logo_bytes_in_db.sql"), "utf8");
    assert.match(mig, /alter table accreditation_logos add column if not exists data bytea/);
    assert.match(mig, /alter table print_logos add column if not exists data bytea/);
  });
});
