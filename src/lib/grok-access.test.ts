import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { canUseGrok, type GrokAccessQuery } from "./grok-access.ts";
import { setOwnerEmails } from "./shop.ts";

const OWNER = "owner@example.com";

const PEOPLE: Record<string, string> = {
  "install-owner": OWNER,
  "shop-owner": "shop-owner@example.com",
  "shop-admin": "admin@example.com",
  developer: "dev@example.com",
  employee: "employee@example.com",
  "it-admin": "it-admin@example.com",
};

function table(rows: Record<string, string>, present = true): GrokAccessQuery {
  return async <T>(text: string, params: unknown[] = []) => {
    if (text.includes("to_regclass")) return [{ reg: present ? "user" : null }] as T[];
    const id = String(params[0] ?? "");
    return [{ email: rows[id] ?? "" }] as T[];
  };
}

describe("canUseGrok", () => {
  after(() => setOwnerEmails([]));

  it("allows only the software-owner email from the user table", async () => {
    setOwnerEmails([OWNER]);
    const q = table(PEOPLE);
    assert.equal(await canUseGrok(q, "install-owner"), true);
    assert.equal(await canUseGrok(q, "  install-owner  "), true);
    assert.equal(await canUseGrok(table({ "install-owner": "Owner@Example.com" }), "install-owner"), true);
    for (const id of ["shop-owner", "shop-admin", "developer", "employee", "it-admin"]) {
      assert.equal(await canUseGrok(q, id), false, id);
    }
    assert.equal(await canUseGrok(q, "missing"), false);
    assert.equal(await canUseGrok(q, ""), false);
    assert.equal(await canUseGrok(table(PEOPLE, false), "install-owner"), false);
    const broken: GrokAccessQuery = async () => {
      throw new Error("database unavailable");
    };
    assert.equal(await canUseGrok(broken, "install-owner"), false);
  });
});
