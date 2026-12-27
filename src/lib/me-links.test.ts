import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { meHomeLinks } from "./me-links.ts";
import { emptyGrants } from "./screens.ts";

const base = { role: "technician", isOwner: false, isDeveloper: false, access: {}, grants: emptyGrants() };
const paths = (m: typeof base) => meHomeLinks(m).map((l) => l.path);

describe("ME home links", () => {
  it("owner sees Inbox and Company mail", () => {
    assert.deepEqual(paths({ ...base, role: "owner", isOwner: true }), ["/me/inbox", "/me/mail-settings"]);
  });
  it("developer sees both", () => {
    assert.deepEqual(paths({ ...base, isDeveloper: true }), ["/me/inbox", "/me/mail-settings"]);
  });
  it("regular user sees neither while the screens are new", () => {
    assert.deepEqual(paths(base), []);
  });
  it("an admin role who cannot open new screens sees neither", () => {
    assert.deepEqual(paths({ ...base, role: "admin" }), []);
  });
});
