import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { API_EXEMPT, moduleForApiPath, moduleIdForHold } from "./gate.ts";

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (name.endsWith(".ts")) out.push(path);
  }
  return out;
}

function urlFrom(rel: string): string {
  const rest = rel.replace(/^src\/routes/, "").replace(/\.ts$/, "").replace(/\/\$$/, "");
  return rest.replace(/\./g, "/");
}

describe("module hold paths", () => {
  it("closes the module screen and leaves Diagnostics and Settings open", () => {
    assert.equal(moduleIdForHold("/diagnostics"), null);
    assert.equal(moduleIdForHold("/diagnostics/deploys"), null);
    assert.equal(moduleIdForHold("/settings"), null);
    assert.equal(moduleIdForHold("/apps/windows"), "windows");
    assert.equal(moduleIdForHold("/apps/local-ai"), "local-ai");
    assert.equal(moduleIdForHold("/apps/document"), "apps");
    assert.equal(moduleIdForHold("/approvals"), "approvals");
    assert.equal(moduleIdForHold("/me"), "me");
    assert.equal(moduleIdForHold("/me/inbox"), "mail");
    assert.equal(moduleIdForHold("/estimates"), "estimate");
    assert.equal(moduleIdForHold("/engineering"), "engineering");
    assert.equal(moduleIdForHold("/"), null);
  });

  it("classifies every API route as held or exempt", () => {
    const root = join(import.meta.dirname, "../../..");
    const found = files(join(root, "src/routes/api")).map((path) => relative(root, path).replaceAll("\\", "/"));
    assert.ok(found.length > 10);
    for (const file of found) {
      const held = moduleForApiPath(urlFrom(file));
      const exempt = (API_EXEMPT as readonly string[]).includes(file);
      assert.ok(held || exempt, file);
      assert.equal(Boolean(held) && exempt, false, file);
    }
  });

  it("maps the office and chat routes onto their modules", () => {
    assert.equal(moduleForApiPath("/api/ai-chat-stream"), "local-ai");
    assert.equal(moduleForApiPath("/api/windows/launch"), "windows");
    assert.equal(moduleForApiPath("/api/chat-live"), "chat");
    assert.equal(moduleForApiPath("/api/call-ring"), "chat");
    assert.equal(moduleForApiPath("/api/ice"), "chat");
    assert.equal(moduleForApiPath("/api/health"), null);
    assert.equal(moduleForApiPath("/api/helper-ask"), null);
    assert.equal(moduleForApiPath("/api/shell-notices"), null);
    assert.ok(API_EXEMPT.includes("src/routes/api/shell-notices.ts"));
  });
});
