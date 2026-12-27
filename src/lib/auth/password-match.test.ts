/**
 * Password show/hide and confirm-match. The component render is bundled so JSX
 * runs under node:test. Forms must use the shared field and stop before the server.
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { reviewedChangePassword } from "./change-password-gate.ts";
import { PASSWORD_MISMATCH, passwordFieldState, passwordMismatch } from "./password-match.ts";
import { takeHomePassphrase } from "../take-home-pass.ts";
import { AUTH_RATE_LIMIT_RULES } from "./rate-limit.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const require = createRequire(import.meta.url);
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

type Fields = {
  PasswordInput: (props: Record<string, unknown>) => ReturnType<typeof createElement>;
  PasswordConfirm: (props: Record<string, unknown>) => ReturnType<typeof createElement>;
};

let fields: Fields;
let bundleDir = "";

async function loadFields() {
  const rolldownPath = require.resolve("rolldown");
  const rolldownMod = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown: (options: Record<string, unknown>) => Promise<{
      write: (options: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, "pw-"));
  const bundle = await rolldownMod.rolldown({
    cwd: root,
    input: join(root, "src/components/password-input.tsx"),
    external: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    resolve: { alias: { "@": join(root, "src") } },
  });
  try {
    await bundle.write({ dir: bundleDir, format: "esm", entryFileNames: "password-input.mjs" });
  } finally {
    await bundle.close();
  }
  fields = (await import(pathToFileURL(join(bundleDir, "password-input.mjs")).href)) as Fields;
}

function html(node: ReturnType<typeof createElement>) {
  return renderToString(node).replace(/&#x27;/g, "'");
}

function assertBlocks(rel: string, call: string) {
  const src = read(rel);
  assert.match(src, /from "@\/components\/password-input"/, rel);
  const gate = src.indexOf("if (mismatch)");
  const server = src.indexOf(`${call}(`);
  assert.ok(gate >= 0, `${rel} checks passwordMismatch`);
  assert.ok(server > gate, `${rel} checks the match before ${call}`);
  assert.match(src.slice(gate, server), /return/);
}

describe("password match", () => {
  it("names the mismatch and treats only equal strings as a match", () => {
    assert.equal(PASSWORD_MISMATCH, "Passwords don't match");
    assert.equal(passwordMismatch("correct horse battery", "correct horse battery"), null);
    assert.equal(passwordMismatch("", ""), null);
    assert.equal(passwordMismatch("correct horse battery", "other horse battery"), "Passwords don't match");
    assert.equal(passwordMismatch("correct horse battery", ""), "Passwords don't match");
  });

  it("hides the password until the toggle is pressed", () => {
    assert.deepEqual(passwordFieldState(false), { type: "password", label: "Show password", pressed: false });
    assert.deepEqual(passwordFieldState(true), { type: "text", label: "Hide password", pressed: true });
  });

  it("blocks a change-password body that does not match and still applies the password rules", () => {
    const mismatch = reviewedChangePassword({
      currentPassword: "current-password",
      newPassword: "correct horse battery",
      confirmPassword: "other horse battery",
      revokeOtherSessions: true,
    });
    assert.deepEqual(mismatch, { ok: false, error: "Passwords don't match" });
    const missing = reviewedChangePassword({ currentPassword: "current-password", newPassword: "correct horse battery" });
    assert.deepEqual(missing, { ok: false, error: "Passwords don't match" });
    assert.equal(reviewedChangePassword(null).ok, false);
    const short = reviewedChangePassword({
      currentPassword: "current-password",
      newPassword: "short",
      confirmPassword: "short",
    });
    assert.deepEqual(short, { ok: false, error: "Use at least 12 characters." });
    const repetitive = reviewedChangePassword({
      currentPassword: "current-password",
      newPassword: "aaaaaaaaaaaaaaa",
      confirmPassword: "aaaaaaaaaaaaaaa",
    });
    assert.deepEqual(repetitive, { ok: false, error: "Use a less repetitive password." });
    const emailName = reviewedChangePassword(
      {
        currentPassword: "current-password",
        newPassword: "owner-sample-2026!",
        confirmPassword: "owner-sample-2026!",
      },
      "owner@example.com",
    );
    assert.deepEqual(emailName, { ok: false, error: "Don't use your email name in the password." });
    const ok = reviewedChangePassword({
      currentPassword: "current-password",
      newPassword: "correct horse battery",
      confirmPassword: "correct horse battery",
      revokeOtherSessions: true,
      confirmPasswordExtra: "nope",
    });
    assert.deepEqual(ok, {
      ok: true,
      forward: {
        currentPassword: "current-password",
        newPassword: "correct horse battery",
        revokeOtherSessions: true,
      },
    });
  });

  it("keeps the change-password rate limit", () => {
    assert.deepEqual(AUTH_RATE_LIMIT_RULES["/change-password"], { window: 10, max: 3 });
  });
});

describe("password field component", () => {
  before(async () => {
    await loadFields();
  });
  after(() => {
    if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  });

  it("starts hidden, with a keyboard button named Show password", () => {
    const page = html(createElement(fields.PasswordInput, {
      id: "shop-password",
      label: "Password",
      value: "correct horse battery",
      onChange: () => undefined,
    }));
    assert.match(page, /id="shop-password"/);
    assert.match(page, /type="password"/);
    assert.doesNotMatch(page, /type="text"/);
    assert.match(page, /type="button"/);
    assert.match(page, /aria-label="Show password"/);
    assert.match(page, /aria-pressed="false"/);
    assert.doesNotMatch(page, /aria-label="Hide password"/);
    assert.match(page, /aria-controls="shop-password"/);
    const src = read("src/components/password-input.tsx");
    assert.match(src, /useState\(false\)/);
    assert.match(src, /passwordFieldState\(visible\)/);
    assert.match(src, /aria-label=\{state\.label\}/);
    assert.match(src, /aria-pressed=\{state\.pressed\}/);
  });

  it("shows Confirm password and the mismatch line, and hides the line when they match", () => {
    const bad = html(createElement(fields.PasswordConfirm, {
      id: "new-pw",
      password: "correct horse battery",
      confirm: "other horse battery",
      onPassword: () => undefined,
      onConfirm: () => undefined,
      attempted: true,
    }));
    assert.match(bad, /Confirm password/);
    assert.match(bad, /id="new-pw-confirm"/);
    assert.match(bad, /Passwords don't match/);
    assert.match(bad, /role="alert"/);
    assert.equal(bad.match(/aria-label="Show password"/g)?.length, 2);
    const typed = html(createElement(fields.PasswordConfirm, {
      id: "new-pw",
      password: "correct horse battery",
      confirm: "other",
      onPassword: () => undefined,
      onConfirm: () => undefined,
      attempted: false,
    }));
    assert.match(typed, /Passwords don't match/);
    const good = html(createElement(fields.PasswordConfirm, {
      id: "new-pw",
      password: "correct horse battery",
      confirm: "correct horse battery",
      onPassword: () => undefined,
      onConfirm: () => undefined,
      attempted: true,
    }));
    assert.doesNotMatch(good, /Passwords don't match/);
  });
});

describe("each password form uses the shared field and blocks a mismatch", () => {
  it("demo signup, invite, reset, owner setup, and account security", () => {
    assertBlocks("src/components/demo-signup.tsx", "startIndustryDemo");
    assertBlocks("src/routes/set-password.tsx", "acceptInviteLink");
    assertBlocks("src/routes/reset-password.tsx", "confirmReset");
    assertBlocks("src/routes/setup.tsx", "submitSetupOwner");
    assertBlocks("src/components/change-password.tsx", "changeAccountPassword");
    for (const rel of [
      "src/components/demo-signup.tsx",
      "src/routes/set-password.tsx",
      "src/routes/reset-password.tsx",
      "src/routes/setup.tsx",
      "src/components/change-password.tsx",
    ]) {
      assert.match(read(rel), /PasswordConfirm/, rel);
      assert.match(read(rel), /confirmPassword/, rel);
    }
    const settings = read("src/routes/me.settings.tsx");
    assert.match(settings, /data-testid="account-security"/);
    assert.match(settings, /SignedInDevices/);
    assert.match(settings, /<ChangePassword\s*\/>/);
  });

  it("sign-in has the toggle and no confirm field", () => {
    const login = read("src/routes/login.tsx");
    assert.match(login, /from "@\/components\/password-input"/);
    assert.match(login, /<PasswordInput/);
    assert.doesNotMatch(login, /PasswordConfirm|Confirm password|confirmPassword/);
  });

  it("server actions reject a mismatch before they store a password", () => {
    const demo = read("src/lib/industry-demo/signup.ts");
    assert.ok(demo.indexOf("passwordMismatch(") < demo.indexOf("passwordProblem("));
    assert.ok(demo.indexOf("passwordMismatch(") < demo.indexOf("hashPassword("));
    const reset = read("src/lib/auth/reset.server.ts");
    assert.ok(reset.indexOf("passwordMismatch(") < reset.indexOf("await takeToken("));
    assert.match(reset, /passwordProblem\(/);
    assert.match(reset, /revokeAllMfaPasses/);
    const invite = read("src/lib/auth/invite.server.ts");
    assert.ok(invite.indexOf("passwordMismatch(") < invite.indexOf("consumeInvite("));
    assert.match(invite, /passwordProblem\(/);
    assert.match(invite, /revokeAllMfaPasses/);
    const setup = read("src/lib/setup-interview.server.ts");
    assert.ok(setup.indexOf("passwordMismatch(") < setup.indexOf("ownerProblem("));
    assert.ok(setup.indexOf("passwordMismatch(") < setup.indexOf("hashPassword("));
    const route = read("src/routes/api/auth/$.ts");
    const fn = route.slice(route.indexOf("async function changePassword"));
    assert.ok(fn.indexOf("reviewedChangePassword") < fn.indexOf("auth.handler"));
    assert.match(fn, /if \(!reviewed\.ok\)/);
    assert.match(route, /INVITE_ONLY/);
    assert.match(route, /beforeLocalSignIn/);
    assert.match(read("src/lib/auth/reset.ts"), /confirmPassword/);
    assert.match(read("src/lib/auth/invite.ts"), /confirmPassword/);
    assert.match(read("src/lib/industry-demo.ts"), /confirmPassword/);
    assert.match(read("src/lib/setup-interview.ts"), /confirmPassword/);
  });
});

function walkSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      walkSources(path, out);
    } else if (/\.(tsx|ts|html)$/.test(entry.name) && !entry.name.includes(".test.")) {
      out.push(path);
    }
  }
  return out;
}

describe("password fields stay on the shared control", () => {
  it("leaves no raw password input outside the seeker HTML helper", () => {
    const raw = /type\s*=\s*["']password["']|type=\{[^}\n]*["']password["']/;
    const allowed = new Set(["src/lib/seeker/pages.server.ts"]);
    const hits: string[] = [];
    for (const path of walkSources(join(root, "src"))) {
      const rel = path.slice(root.length + 1).replaceAll("\\", "/");
      if (!raw.test(readFileSync(path, "utf8"))) continue;
      hits.push(rel);
      assert.ok(allowed.has(rel), rel);
    }
    assert.deepEqual(hits, ["src/lib/seeker/pages.server.ts"]);
  });

  it("gives the seeker HTML its own eye control and confirm check", () => {
    const page = read("src/lib/seeker/pages.server.ts");
    assert.equal(page.match(/type="password"/g)?.length, 1);
    assert.match(page, /class="pw-eye"/);
    assert.match(page, /aria-controls="\$\{p\.id\}"/);
    assert.match(page, /aria-label="Show password"/);
    assert.match(page, /data-pw-new/);
    assert.match(page, /data-pw-confirm/);
    assert.match(page, /Confirm password/);
    assert.ok(page.indexOf('confirm: f.get("confirm")') < page.indexOf("auth.api.signUpEmail"));
    assert.ok(page.indexOf("passwordMismatch(") < page.indexOf("auth.api.resetPassword"));
    assert.match(read("src/lib/seeker/seeker-core.ts"), /passwordMismatch\(/);
    const careers = read("src/lib/careers.server.ts");
    assert.match(careers, /seekerPasswordCsp/);
    assert.doesNotMatch(careers, /script-src[^;]*unsafe-inline/);
  });

  it("refuses a take-home passphrase that does not match before it seals", () => {
    assert.throws(() => takeHomePassphrase("correct horse", "other horse"), /Passwords don't match/);
    assert.throws(() => takeHomePassphrase("short", "short"), /8 characters/);
    assert.equal(takeHomePassphrase("correct horse", "correct horse"), "correct horse");
    const home = read("src/components/take-home.tsx");
    assert.match(home, /PasswordConfirm/);
    assert.ok(home.indexOf("takeHomePassphrase(") < home.indexOf("encryptPack("));
  });

  it("uses the shared account card on every account screen", () => {
    for (const rel of [
      "src/routes/login.tsx",
      "src/routes/set-password.tsx",
      "src/routes/reset-password.tsx",
      "src/routes/verify-email.tsx",
      "src/routes/mfa.tsx",
      "src/routes/setup.tsx",
    ]) {
      assert.match(read(rel), /<AccountFrame/, rel);
    }
    assert.match(read("src/components/change-password.tsx"), /gate-card/);
    assert.match(read("src/components/demo-signup.tsx"), /<AccountButton/);
    const css = read("src/components/gate-chrome.css");
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(css, /animation:\s*none/);
    const careers = read("src/lib/careers.server.ts");
    assert.match(careers, /prefers-reduced-motion:reduce/);
    assert.match(careers, /class="acct"|\.acct\{/);
    assert.match(read("src/lib/seeker/pages.server.ts"), /class="acct"/);
  });
});
