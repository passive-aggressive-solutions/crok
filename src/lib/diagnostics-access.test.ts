/**
 * Diagnostics seat: page and API, read and write, for every shop role.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diagnosticsAccess, diagnosticsHttpStatus, type DiagnosticsSeat } from "./install-ops.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "./screens.ts";
import { isItAdminRole, roleSlug } from "./storage-volume-jobs-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const SYSTEM_ROLES = ["owner", "admin", "it_admin", "it", "chief_estimator", "estimator", "viewer", "developer"] as const;

const WRITE = new Set(["it_admin", "developer"]);
const READ = new Set(["owner", "it_admin", "developer"]);

function seat(role: string, extra: Partial<DiagnosticsSeat> = {}): DiagnosticsSeat {
  return { role, isOwner: role === "owner", isDeveloper: role === "developer", ...extra };
}

describe("Diagnostics role seat", () => {
  it("covers every system role", () => {
    assert.match(
      read("src/lib/access.ts"),
      /export const SYSTEM_ROLES = \["owner", "admin", "it_admin", "it", "chief_estimator", "estimator", "viewer", "developer"\] as const;/,
    );
  });

  const diag = screenByNo(200)!;
  const deploys = screenByNo(210)!;

  for (const role of SYSTEM_ROLES) {
    const who = seat(role);
    const page = [diag, deploys].map((screen) =>
      canOpenScreen(
        {
          isOwner: who.isOwner === true,
          isDeveloper: who.isDeveloper === true,
          role,
          access: {},
          grants: emptyGrants(),
        },
        screen,
      ),
    );

    it(`${role} page`, () => {
      assert.deepEqual(page, [READ.has(role), READ.has(role)], role);
    });

    it(`${role} API read and write`, () => {
      assert.equal(diagnosticsHttpStatus(who, "read"), READ.has(role) ? 200 : 403, `${role} read`);
      assert.equal(diagnosticsHttpStatus(who, "write"), WRITE.has(role) ? 200 : 403, `${role} write`);
      if (WRITE.has(role)) assert.equal(diagnosticsAccess(who), "write");
      else if (READ.has(role)) assert.equal(diagnosticsAccess(who), "read");
      else assert.equal(diagnosticsAccess(who), "none");
    });
  }

  it("treats the business owner as read-only and the developer flag as write", () => {
    assert.equal(diagnosticsAccess({ role: "estimator", isOwner: true }), "read");
    assert.equal(diagnosticsHttpStatus({ role: "estimator", isOwner: true }, "write"), 403);
    assert.equal(diagnosticsAccess({ role: "owner", isOwner: true, softwareOwner: false }), "read");
    assert.equal(diagnosticsAccess({ role: "owner", isDeveloper: true }), "write");
    assert.equal(diagnosticsAccess({ role: "IT Admin" }), "write");
    assert.equal(diagnosticsAccess({ role: "it-admin" }), "write");
    assert.equal(diagnosticsAccess({ role: "it" }), "none");
    for (const role of ["it_admin", "IT Admin", "it-admin", "it", "owner", "admin", "developer"]) {
      const admin = isItAdminRole({ role });
      assert.equal(admin, roleSlug(role) === "it_admin", role);
      assert.equal(diagnosticsAccess({ role }) === "write", admin || roleSlug(role) === "developer", role);
    }
    assert.doesNotMatch(read("src/lib/install-ops.ts"), /from\s+["'][^"']*storage-/);
    assert.equal(diagnosticsHttpStatus({ role: "project_manager" }, "read"), 403);
    assert.equal(diagnosticsHttpStatus({ role: "project_manager" }, "write"), 403);
  });

  it("software owner may change Diagnostics; a business owner may only look", () => {
    // Business owner = read. Software owner = write.
    const softwareOwner: DiagnosticsSeat = { role: "owner", isOwner: true, softwareOwner: true };
    const businessOwner: DiagnosticsSeat = { role: "owner", isOwner: true, softwareOwner: false };
    assert.equal(diagnosticsAccess(softwareOwner), "write");
    assert.equal(diagnosticsHttpStatus(softwareOwner, "read"), 200);
    assert.equal(diagnosticsHttpStatus(softwareOwner, "write"), 200);
    assert.equal(diagnosticsAccess({ role: "estimator", softwareOwner: true }), "write");
    assert.equal(diagnosticsAccess(businessOwner), "read");
    assert.equal(diagnosticsHttpStatus(businessOwner, "read"), 200);
    assert.equal(diagnosticsHttpStatus(businessOwner, "write"), 403);
    assert.equal(diagnosticsAccess({ role: "owner" }), "read");
    for (const role of ["it_admin", "developer"]) {
      assert.equal(diagnosticsAccess(seat(role)), "write", role);
      assert.equal(diagnosticsHttpStatus(seat(role), "write"), 200, role);
    }
    for (const role of ["admin", "it", "chief_estimator", "estimator", "viewer"]) {
      assert.equal(diagnosticsAccess(seat(role)), "none", role);
      assert.equal(diagnosticsHttpStatus(seat(role), "read"), 403, role);
      assert.equal(diagnosticsHttpStatus(seat(role), "write"), 403, role);
    }
    const rule = read("src/lib/install-ops.ts");
    assert.match(rule, /Business owner = read\. Software owner = write\./);
    const server = read("src/lib/install-ops.server.ts");
    assert.match(server, /softwareOwner: isOwnerEmail\(/);
    assert.match(server, /select coalesce\(email, ''\) as email from "user"/);
    assert.doesNotMatch(rule, /from\s+["'][^"']*shop["']/);
  });
});

describe("Diagnostics gates", () => {
  it("read APIs check the read seat and write APIs check the write seat", () => {
    const reads = [
      ["src/lib/diagnostics.ts", "getDiagnostics"],
      ["src/lib/diagnostics.ts", "getConfigCheck"],
      ["src/lib/diagnostics.ts", "loadDiagnosticsGate"],
      ["src/lib/db-diagnostics.ts", "getDbDiagnostics"],
      ["src/lib/deploys.ts", "getDeploysBoard"],
      ["src/lib/mfa.ts", "listMfaPeople"],
    ] as const;
    for (const [file, fn] of reads) {
      const src = read(file);
      const start = src.indexOf(`export const ${fn}`);
      assert.ok(start >= 0, fn);
      const body = src.slice(start, start + 700);
      assert.match(body, /assertDiagnosticsRead|assertOps\(/, fn);
    }
    const pipeline = read("src/lib/pipeline.ts");
    assert.match(pipeline, /assertOps\(context\.userId, true\)/);
    const mail = read("src/lib/system-mail-settings.ts");
    assert.match(mail, /mode === "read"[\s\S]*assertDiagnosticsWrite/);
    const desk = read("src/lib/dependencies/desk.ts");
    assert.match(desk, /assertDiagnosticsWrite/);
    assert.match(desk, /mode === "read"/);
    const coder = read("src/lib/coder-desk.ts");
    assert.match(coder, /canWrite: diagnosticsWrite/);
    assert.match(coder, /Business owner = read\. Software owner = write\./);
    for (const fn of ["submitCoderJob", "cancelCoderJob", "setCoderSkillEnabled", "createCoderCredential", "revokeCoderCredential"]) {
      const start = coder.indexOf(`export const ${fn}`);
      assert.ok(start >= 0, fn);
      const body = coder.slice(start, start + 500);
      assert.match(body, /actor\(context\.userId\)/, fn);
    }
    assert.match(read("src/lib/coder-desk-store.ts"), /assertDeskWrite/);
    assert.match(read("src/components/coder-desk.tsx"), /Read only\. IT admin, developer, and the owner account can change this desk\./);
    assert.match(read("src/lib/install-ops.server.ts"), /setResponseStatus\(403\)/);
  });

  it("drops the all-clear green strip and keeps the amber and red pills", () => {
    const board = read("src/components/diag-ui.tsx");
    assert.match(board, /if \(!bad\.length\) return null/);
    assert.doesNotMatch(board, />green</);
    const page = read("src/components/infrastructure-diagnostics.tsx");
    assert.match(page, /bad\.length \? <FaultBoard/);
    assert.match(page, /screenAmber && "border-warn/);
    assert.match(page, /screenRed && "border-danger/);
    assert.match(read("src/components/dependency-diagnostics.tsx"), /tone\.tone === "amber"/);
    assert.match(read("src/components/dependency-diagnostics.tsx"), /tone\.tone === "red"/);
  });
});
