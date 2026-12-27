import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PASSKEY_ONLY_REFUSAL,
  canSetPasskeyOnly,
  passkeyFirstAllowed,
  passkeySignInOffer,
  passwordSignInRefusal,
  signInCompletes,
  totpLoginRefusal,
} from "./passkey-policy-core.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("passkey sign-in", () => {
  it("keeps the password as the first factor, then asks for the passkey", () => {
    assert.deepEqual(passkeySignInOffer({ passkeys: 0, companyRequires: false }), {
      passkey: false,
      password: true,
      backup: false,
      second: "authenticator",
      passkeyFirst: false,
    });
    assert.equal(passwordSignInRefusal({ passkeys: 0, companyRequires: false }), null);
    const enrolled = passkeySignInOffer({ passkeys: 1, companyRequires: false });
    assert.equal(enrolled.passkey, true);
    assert.equal(enrolled.password, true);
    assert.equal(enrolled.backup, true);
    assert.equal(enrolled.second, "passkey");
    assert.equal(passwordSignInRefusal({ passkeys: 2, companyRequires: false }), null);
    assert.equal(passkeySignInOffer({ passkeys: 2, companyRequires: false }).backup, false);
    assert.equal(passkeySignInOffer({ passkeys: 2, companyRequires: true }).second, "passkey");
  });

  it("lets an enrolled user finish password then passkey, and refuses totp and email", () => {
    const person = { passkeys: 1, companyRequires: false };
    assert.equal(passwordSignInRefusal(person), null);
    assert.equal(signInCompletes({ ...person, passwordOk: true, step: "passkey" }), true);
    assert.equal(signInCompletes({ ...person, passwordOk: true, step: "totp" }), false);
    assert.equal(signInCompletes({ ...person, passwordOk: true, step: "email" }), false);
    assert.equal(signInCompletes({ ...person, passwordOk: false, step: "passkey" }), false);
    assert.equal(totpLoginRefusal(person), "Confirm with the passkey on this device.");
    assert.equal(signInCompletes({ passkeys: 3, companyRequires: true, passwordOk: true, step: "passkey" }), true);
    assert.equal(signInCompletes({ passkeys: 3, companyRequires: true, passwordOk: true, step: "email" }), false);
  });

  it("sends a shop that requires passkeys, and a person with none, to enrollment", () => {
    const none = { passkeys: 0, companyRequires: true };
    assert.equal(passwordSignInRefusal(none), null);
    assert.equal(passkeySignInOffer(none).password, true);
    assert.equal(passkeySignInOffer(none).passkey, false);
    assert.equal(passkeySignInOffer(none).second, "enroll");
    assert.equal(signInCompletes({ ...none, passwordOk: true, step: "enroll" }), true);
    assert.equal(signInCompletes({ ...none, passwordOk: true, step: "totp" }), false);
    assert.equal(signInCompletes({ ...none, passwordOk: true, step: "email" }), false);
    assert.equal(signInCompletes({ ...none, passwordOk: true, step: "passkey" }), false);
    assert.match(totpLoginRefusal(none) ?? "", /Add a passkey/);
    assert.equal(passkeySignInOffer({ passkeys: 0, companyRequires: false }).second, "authenticator");
    assert.equal(signInCompletes({ passkeys: 0, companyRequires: false, passwordOk: true, step: "totp" }), true);
    assert.equal(totpLoginRefusal({ passkeys: 0, companyRequires: false }), null);
  });

  it("keeps passkey-only sign-in off by default and refuses the password only for a person with a passkey", () => {
    // Default (switch missing or off): password first, exactly as before.
    for (const passkeys of [0, 1, 3]) {
      assert.equal(passwordSignInRefusal({ passkeys, companyRequires: false }), null);
      assert.equal(passwordSignInRefusal({ passkeys, companyRequires: true, passkeyOnly: false }), null);
      assert.equal(passkeySignInOffer({ passkeys, companyRequires: false }).passkeyFirst, false);
    }
    // Switch on: a person with a passkey signs in with it alone; the password is refused.
    const on = { passkeys: 1, companyRequires: false, passkeyOnly: true };
    assert.equal(passkeyFirstAllowed(on), true);
    assert.equal(passkeySignInOffer(on).password, false);
    assert.equal(passkeySignInOffer(on).passkeyFirst, true);
    assert.equal(passwordSignInRefusal(on), PASSKEY_ONLY_REFUSAL);
    assert.equal(signInCompletes({ ...on, passwordOk: true, step: "passkey" }), false);
    assert.equal(signInCompletes({ ...on, passwordOk: true, step: "totp" }), false);
    assert.equal(totpLoginRefusal(on), "Confirm with the passkey on this device.");
    // No lockout: a person with no passkey keeps the password even with the switch on.
    const none = { passkeys: 0, companyRequires: false, passkeyOnly: true };
    assert.equal(passkeyFirstAllowed(none), false);
    assert.equal(passwordSignInRefusal(none), null);
    assert.equal(signInCompletes({ ...none, passwordOk: true, step: "totp" }), true);
    const mustEnroll = { passkeys: 0, companyRequires: true, passkeyOnly: true };
    assert.equal(passwordSignInRefusal(mustEnroll), null);
    assert.equal(passkeySignInOffer(mustEnroll).second, "enroll");
  });

  it("lets an account with no password sign in with its passkey, and never without one", () => {
    assert.equal(passkeyFirstAllowed({ passkeys: 1, companyRequires: false, hasPassword: false }), true);
    assert.equal(passkeyFirstAllowed({ passkeys: 0, companyRequires: false, hasPassword: false }), false);
    assert.equal(passkeyFirstAllowed({ passkeys: 1, companyRequires: false, hasPassword: true }), false);
    assert.equal(passkeyFirstAllowed({ passkeys: 1, companyRequires: false }), false);
  });

  it("lets only an owner change passkey-only sign-in", () => {
    assert.equal(canSetPasskeyOnly({ isOwner: true }), true);
    assert.equal(canSetPasskeyOnly({ role: "owner" }), true);
    assert.equal(canSetPasskeyOnly({ role: "developer" }), false);
    assert.equal(canSetPasskeyOnly({ role: "admin" }), false);
    assert.equal(canSetPasskeyOnly({ isOwner: false, role: "estimator" }), false);
  });

  it("wires passkey-only behind step-up, the auth route guards, and no SMS", () => {
    const admin = read("src/lib/auth/passkey-admin.ts");
    assert.match(admin, /commitMajorStep\(q, context\.userId, "passkey\.only"/);
    assert.match(admin, /canSetPasskeyOnly/);
    assert.doesNotMatch(admin.slice(admin.indexOf("setShopPasskeyOnly")), /delete from shop_mfa_passkey/);
    const first = read("src/lib/auth/passkey-first.server.ts");
    assert.match(first, /passkeyFirstAllowed/);
    assert.match(first, /takeChallenge/);
    assert.match(first, /bumpPasskeyCounter/);
    assert.match(first, /createSession/);
    assert.doesNotMatch(first, /delete from shop_mfa_passkey/);
    assert.doesNotMatch(first, /sms|text message/i);
    const route = read("src/routes/api/auth/$.ts");
    assert.match(route, /"\/passkey-first\/options", "\/passkey-first\/verify"/);
    const guard = read("src/lib/auth/local-signin.server.ts");
    assert.match(guard, /passwordSignInRefusal/);
    assert.match(read("migrations/0282_passkey_only_sign_in.sql"), /passkey_only boolean not null default false/);
  });

  it("shows the password on the sign-in form unless passkey-first is open, then offers the passkey", () => {
    const login = read("src/routes/login.tsx");
    assert.match(login, /Sign in, then confirm with your passkey or authenticator\./);
    assert.match(login, /After your password, confirm with the passkey on this device\./);
    assert.match(login, /Ask your CROK owner or admin to send you an invite link/);
    assert.match(login, /offer\.passkeyFirst \? \(/);
    assert.match(login, /Sign in with a passkey/);
    assert.match(login, /\/passkey-first\/options/);
    assert.match(login, /\/passkey-first\/verify/);
    const mfa = read("src/routes/mfa.tsx");
    assert.match(mfa, /second === "passkey"/);
    assert.match(mfa, /second === "enroll"/);
    assert.match(mfa, /mfaBeginPasskey/);
    assert.match(mfa, /mfaBeginPasskeyEnroll/);
  });
});
