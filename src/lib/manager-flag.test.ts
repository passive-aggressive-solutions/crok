import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { approvesWithoutManagerFlag, canApproveWithManagerFlag, MANAGER_REQUIRED } from "./manager-flag.ts";

describe("is manager", () => {
  it("lets owner and admin approve without the flag, and requires it for everyone else", () => {
    const owner = { role: "owner", isOwner: true, isManager: false };
    const admin = { role: "admin", isOwner: false, isManager: false };
    const developer = { role: "estimator", isDeveloper: true, isManager: false };
    const labeled = { role: "custom", roleLabel: "Owner", isManager: false };
    const chief = { role: "chief_estimator", isManager: false };
    const manager = { role: "foreman", isManager: true };
    assert.equal(approvesWithoutManagerFlag(owner), true);
    assert.equal(approvesWithoutManagerFlag(admin), true);
    assert.equal(approvesWithoutManagerFlag(developer), true);
    assert.equal(approvesWithoutManagerFlag(labeled), true);
    assert.equal(approvesWithoutManagerFlag(chief), false);
    assert.equal(canApproveWithManagerFlag(chief), false);
    assert.equal(canApproveWithManagerFlag(manager), true);
    assert.equal(canApproveWithManagerFlag(admin), true);
    assert.match(MANAGER_REQUIRED, /manager/);
  });

  it("does not mark anyone a manager in migration 0170", () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0170_manager_pto.sql"), "utf8");
    assert.match(sql, /is_manager boolean not null default false/);
    assert.match(sql, /pto_requests/);
    assert.doesNotMatch(sql, /update\s+employees/i);
    assert.doesNotMatch(sql, /is_manager\s*=\s*true/i);
    assert.match(sql, /0156 is reserved and unused/);
    assert.match(sql, /0170/);
  });
});
