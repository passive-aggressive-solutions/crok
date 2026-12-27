import { test } from "node:test";
import assert from "node:assert/strict";
import { pickOwners } from "./owner-core.ts";
import {
  isOwnerEmail,
  ownerEmails,
  setOwnerEmails,
  LEGACY_OWNER_EMAILS,
  PROTECTED_SHOP_EMAIL,
  protectedShopEmails,
  refuseProtectedShopEmail,
} from "./shop.ts";

test("local sign-in has no built-in owner; broker mode keeps the legacy owner", () => {
  delete process.env.CROK_OWNER_EMAILS;
  delete process.env.CROK_AUTH_BROKER;
  delete process.env.CROK_AUTH_MODE;
  setOwnerEmails([]);
  assert.deepEqual(ownerEmails(), []);
  assert.equal(isOwnerEmail("owner@example.com"), false);
  process.env.CROK_AUTH_MODE = "broker";
  try {
    assert.deepEqual(ownerEmails(), [...LEGACY_OWNER_EMAILS]);
    assert.equal(isOwnerEmail(" Owner@Example.com "), false);
  } finally {
    delete process.env.CROK_AUTH_MODE;
  }
});

test("CROK_OWNER_EMAILS overrides the fallback", () => {
  process.env.CROK_OWNER_EMAILS = "boss@acme.test, x";
  setOwnerEmails([]);
  assert.deepEqual(ownerEmails(), ["boss@acme.test"]);
  assert.equal(isOwnerEmail("owner@example.com"), false);
  delete process.env.CROK_OWNER_EMAILS;
});

test("import and invite share one protected set: install owner and developer", () => {
  setOwnerEmails(["Doug@install.test"]);
  try {
    assert.deepEqual(protectedShopEmails(), ["doug@install.test", "dev@example.com"]);
    assert.equal(refuseProtectedShopEmail(" DOUG@install.test "), PROTECTED_SHOP_EMAIL);
    assert.equal(refuseProtectedShopEmail("dev@example.com"), PROTECTED_SHOP_EMAIL);
    assert.equal(refuseProtectedShopEmail("pat@shop.test"), null);
    assert.equal(refuseProtectedShopEmail("not-an-email"), null);
  } finally {
    setOwnerEmails([]);
  }
});

test("stored owner replaces the fallback", () => {
  setOwnerEmails(pickOwners(["Owner@Acme.test", "", null, "owner@acme.test"]));
  assert.deepEqual(ownerEmails(), ["owner@acme.test"]);
  assert.equal(isOwnerEmail("owner@example.com"), false);
  assert.equal(isOwnerEmail("owner@acme.test.evil.com"), false);
  setOwnerEmails([]);
});
