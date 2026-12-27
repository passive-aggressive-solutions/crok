/**
 * CROK rule: nothing opens without sign-in, except this explicit allowlist.
 * Crawls every page route, every raw API route, every server function and every Nitro
 * server middleware, and fails if something new answers before sign-in.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
const src = join(root, "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(root, p).replaceAll("\\", "/");
const read = (p: string) => readFileSync(p, "utf8");

/** Pages that must open before sign-in. */
export const PUBLIC_PAGES = new Set([
  "src/routes/index.tsx", // signed-out marketing only; a session is redirected to /me
  "src/routes/hardware.tsx", // public hardware guide; marketing chrome, no shop data
  "src/routes/login.tsx", // sign-in
  "src/routes/reset-password.tsx", // single-use token, no account data
  "src/routes/verify-email.tsx", // single-use token, no account data
  "src/routes/set-password.tsx", // single-use invite token, shows only the invited email
  "src/routes/setup.tsx", // one-time installer setup token; no account data until submitted
]);
/** Server functions that answer before sign-in (reset/verify only; no data). */
export const PUBLIC_SERVER_FNS = new Set([
  "src/lib/auth/reset.ts#getResetStatus",
  "src/lib/auth/sign-in-options.ts#getSignInOptions",
  "src/lib/auth/sign-in-options.ts#getPasskeyOffer",
  "src/lib/auth/reset.ts#requestReset",
  "src/lib/auth/reset.ts#confirmReset",
  "src/lib/auth/reset.ts#confirmVerify",
  "src/lib/industry-demo.ts#startIndustryDemo",
  "src/lib/industry-demo.ts#getIndustryDemoCaptcha", // public site key only; no account data
  "src/lib/auth/invite.ts#checkInviteLink",
  "src/lib/auth/invite.ts#acceptInviteLink",
  "src/lib/setup-interview.ts#getSetupInterview",
  "src/lib/setup-interview.ts#submitSetupOwner",
  "src/lib/setup-interview.ts#submitSetupCompany",
  "src/lib/setup-interview.ts#submitSetupMail",
  "src/lib/setup-interview.ts#testSetupMail",
  "src/lib/setup-interview.ts#finishSetupInterview",
]);
/** Raw (non-API) routes: handlers only, no page. Each must call an auth guard, like the routes under src/routes/api. */
export const RAW_ROUTES = new Set(["src/routes/lab.sites.$.ts"]);
/** Raw API routes exempt from the guard: Better Auth's own handler is the sign-in endpoint. */
export const PUBLIC_API = new Set(["src/routes/api/auth/$.ts"]);
/** Nitro middleware reviewed: request time and size (never a page), cache headers (never answers), careers host (public careers site, its own host only), demo 503 fence, dependency 503 for a module that is offline or missing a required service (signed-in only; signed-out callers fall through), PWA head tags, security headers (adds headers only, never answers), remote gate (desk and sign-in; report mode allows and records would-refuse), mail network (only refuses: mail pages and mail APIs off the home network or overlay VPN), LAN-only (off by default; when an owner turns it on, only refuses requests from outside the allowed networks). */
export const SERVER_MIDDLEWARE = new Set([
  "server/middleware/crok-bound.ts",
  "server/middleware/crok-cache.ts",
  "server/middleware/crok-careers.ts",
  "server/middleware/crok-demo.ts",
  "server/middleware/crok-security-headers.ts",
  "server/middleware/grok-pwa.ts",
  "server/middleware/crok-dependency-hold.ts",
  "server/middleware/crok-lab-share.ts",
  "server/middleware/crok-lab-sites-gate.ts",
  "server/middleware/crok-link-showcase.ts",
  "server/middleware/crok-remote-gate.ts",
  "server/middleware/crok-mail-network.ts",
  "server/middleware/crok-access-lan-only.ts",
]);

/** Middleware names that require sign-in: authMiddleware plus anything built on top of it. */
function authedMiddlewareNames(): Set<string> {
  const names = new Set(["authMiddleware"]);
  const defs: { name: string; deps: string[] }[] = [];
  for (const p of walk(src)) {
    const s = read(p);
    for (const m of s.matchAll(/export const (\w+Middleware)\s*=\s*createMiddleware\([^)]*\)\s*\.middleware\(\s*\[([^\]]*)\]/g)) {
      defs.push({ name: m[1]!, deps: m[2]!.split(",").map((d) => d.trim()).filter(Boolean) });
    }
    // Factories: function f(...) { return createMiddleware(...).middleware([authMiddleware]) ... }
    for (const f of s.matchAll(/\nfunction (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
      const dep = /createMiddleware\([^)]*\)\s*\.middleware\(\s*\[([^\]]*)\]/.exec(f[2]!);
      if (!dep) continue;
      for (const m of s.matchAll(new RegExp(`export const (\\w+Middleware)\\s*=\\s*${f[1]}\\(`, "g"))) {
        defs.push({ name: m[1]!, deps: dep[1]!.split(",").map((d) => d.trim()).filter(Boolean) });
      }
    }
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of defs) if (!names.has(d.name) && d.deps.some((x) => names.has(x))) {
        names.add(d.name);
        changed = true;
      }
  }
  return names;
}
const AUTHED = authedMiddlewareNames();
const usesAuth = (chain: string) => {
  const m = /\.middleware\(\s*\[([^\]]*)\]/.exec(chain);
  return Boolean(m && m[1]!.split(",").some((x) => AUTHED.has(x.trim())));
};

describe("auth crawl: pages", () => {
  const pages = walk(join(src, "routes")).filter(
    (p) => !rel(p).startsWith("src/routes/api/") && !p.endsWith("__root.tsx") && !RAW_ROUTES.has(rel(p)),
  );
  it("finds pages", () => assert.ok(pages.length > 20));
  for (const p of pages) {
    const r = rel(p);
    if (PUBLIC_PAGES.has(r)) continue;
    it(`${r} needs sign-in`, () => {
      const s = read(p);
      const redirectOnly = /throw redirect\(/.test(s) || /<Navigate to=/.test(s) && !/useQuery|createServerFn/.test(s);
      const layoutOnly = /<Outlet \/>/.test(s) && !/useQuery|createServerFn/.test(s);
      // The component may come from src/components (e.g. NewEstimateScreen -> AppShell).
      const imported = [...s.matchAll(/from "@\/components\/([\w-]+)"/g)].map((m) => join(src, "components", `${m[1]}.tsx`));
      const gated = (t: string) => /AppShell|RedirectToSignIn/.test(t);
      const ok = redirectOnly || layoutOnly || gated(s) || imported.some((f) => existsSync(f) && gated(read(f)));
      assert.ok(ok, `${r} renders without a sign-in gate (AppShell / RedirectToSignIn)`);
    });
  }
});

describe("auth crawl: server functions", () => {
  const fns: { file: string; name: string; chain: string }[] = [];
  for (const p of walk(src)) {
    const s = read(p);
    for (const m of s.matchAll(/export const (\w+)\s*=\s*createServerFn\(/g)) {
      const end = s.indexOf(".handler(", m.index!);
      fns.push({ file: rel(p), name: m[1]!, chain: s.slice(m.index!, end < 0 ? undefined : end) });
    }
  }
  it("finds server functions", () => assert.ok(fns.length > 100));
  it("knows the derived auth middlewares", () => assert.ok(AUTHED.has("crokpitMiddleware") && AUTHED.size > 2));
  for (const f of fns) {
    const key = `${f.file}#${f.name}`;
    if (PUBLIC_SERVER_FNS.has(key)) {
      it(`${key} is public on purpose`, () => assert.ok(!usesAuth(f.chain)));
      continue;
    }
    it(`${key} needs sign-in`, () => {
      const noMfa = /\.middleware\(\s*\[[^\]]*\bauthMiddlewareNoMfa\b/.test(f.chain) && f.file === "src/lib/mfa.ts";
      assert.ok(usesAuth(f.chain) || noMfa, `${key} has no auth middleware`);
    });
  }
  it("the MFA-exempt middleware is used only by the MFA screens", () => {
    for (const p of walk(src)) {
      const r = rel(p);
      if (r === "src/lib/auth/middleware.ts" || r === "src/lib/mfa.ts") continue;
      assert.ok(!read(p).includes("authMiddlewareNoMfa"), `${r} must not skip MFA`);
    }
  });
});

describe("auth crawl: raw API routes and server middleware", () => {
  const GUARDS = ["authorizeRoute(", "authorizeModuleApi(", "ingestTokenOk(", "agentTokenOk(", "requireUserId(", "authMiddleware", "forgejoWebhookOk(", "acceptRunnerFeed("];
  for (const p of walk(join(src, "routes", "api"))) {
    const r = rel(p);
    if (PUBLIC_API.has(r)) continue;
    it(`${r} calls an auth guard`, () => assert.ok(GUARDS.some((g) => read(p).includes(g))));
  }
  for (const r of RAW_ROUTES) {
    it(r + " calls an auth guard", () => assert.ok(GUARDS.some((g) => read(join(root, r)).includes(g))));
  }
  it("no unreviewed Nitro middleware", () => {
    const dir = join(root, "server", "middleware");
    const found = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => `server/middleware/${f}`) : [];
    assert.deepEqual(found.sort(), [...SERVER_MIDDLEWARE].sort());
  });
});
