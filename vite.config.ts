import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { grokPwaPlugin } from "./scripts/grok-pwa-plugin.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";
import { isMigrationFile } from "./scripts/migration-plan.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 *
 * Vite awaiting the hook puts this on time-to-first-render, so an app with no
 * migrations — no schema to apply — skips it entirely rather than paying for a
 * PGLite instance it never queries.
 */
/**
 * The dev client evaluates shared modules that import node:zlib and node:crypto.
 * Those calls belong on the server. The stub only replaces the client binding.
 */
function nodeClientStubPlugin(): Plugin {
  const stub = fileURLToPath(new URL("./src/lib/zlib-client-stub.ts", import.meta.url));
  const ids = new Set(["node:zlib", "zlib", "node:crypto", "crypto"]);
  return {
    name: "crok:node-client-stub",
    enforce: "pre",
    resolveId(id, _importer, options) {
      if (options?.ssr) return null;
      if (ids.has(id)) return stub;
      return null;
    },
  };
}

function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Live-preview OAuth popup — handled HERE so the agent never has to create a
 * `/auth/popup` route (and cannot break it by scaffolding a React page that
 * paints the full app shell in the popup).
 *
 * `signIn` (client.ts) opens `/auth/popup?providerId=…` in a top-level window.
 * This middleware runs before TanStack Start, calls `handleAuthPopupRequest`,
 * and returns the 302 / completion HTML. Deployed apps do not use the popup
 * (full-page OAuth redirect), so `apply: "serve"` is enough.
 */
function authPopupPlugin(): Plugin {
  return {
    name: "app-builder:auth-popup",
    apply: "serve",
    configureServer(server) {
      // Register immediately (not in a returned post-hook) so we run BEFORE
      // TanStack Start / the SPA HTML fallback. A model-authored
      // `src/routes/auth/popup.tsx` React page must never win this path.
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/auth/popup") {
            next();
            return;
          }
          if ((req.method ?? "GET").toUpperCase() !== "GET") {
            res.statusCode = 405;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Method Not Allowed");
            return;
          }

          const host = String(
            req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080",
          );
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );
          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          // Ensure Host is the public preview host so Better Auth's dynamic
          // baseURL / redirect_uri match the popup origin.
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: "GET",
            headers: requestHeaders,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/popup.server.ts")) as {
            handleAuthPopupRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthPopupRequest(request);

          res.statusCode = response.status;
          // Preserve multiple Set-Cookie headers (OAuth state + session).
          const setCookies =
            typeof response.headers.getSetCookie === "function"
              ? response.headers.getSetCookie()
              : [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          for (const cookie of setCookies) {
            res.appendHeader("set-cookie", cookie);
          }
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[app-builder] /auth/popup handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("auth popup failed");
          }
        }
      });
    },
  };
}

/**
 * SheetJS parse worker for the self-host server. Nitro bundles the app, and the
 * deb package does not ship node_modules/xlsx, so the worker is a second SSR
 * bundle written beside index.mjs after Nitro finishes. `emptyOutDir` stays
 * false. The self-host server reads the worker from beside index.mjs.
 */
/**
 * Fail the build when a server chunk imports a package Node cannot open.
 * Staging health is too late: a missing entry (tslib/index.js) already
 * passed the deb build and then crashed crok.service.
 */
function serverOutputResolvePlugin(): Plugin {
  return {
    name: "crok:server-output-resolve",
    apply: "build",
    buildApp: {
      order: "post",
      handler() {
        const root = process.cwd();
        if (!existsSync(join(root, ".output/nitro.json"))) return;
        // A child process, not an import. Vite bundles vite.config.ts and
        // would otherwise load this module while loading the config. On
        // Node 22.14 that load is the whole package build.
        const script = join(root, "scripts/server-output-resolve.mjs");
        const serverDir = join(root, ".output/server");
        return new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, [script, serverDir], { cwd: root, stdio: "inherit" });
          child.once("error", reject);
          child.once("exit", (code) => {
            if (code === 0) resolve();
            else reject(new Error("server output has imports that do not resolve"));
          });
        });
      },
    },
  };
}

function emitEstimatingWorkerPlugin(): Plugin {
  return {
    name: "crok:estimating-parse-worker",
    apply: "build",
    buildApp: {
      order: "post",
      handler() {
        const root = process.cwd();
        if (!existsSync(join(root, ".output/nitro.json"))) return;
        const script = join(root, "scripts/emit-estimating-worker.mjs");
        return new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, [script], { cwd: root, stdio: "inherit" });
          child.once("error", reject);
          child.once("exit", (code) => {
            if (code === 0) resolve();
            else reject(new Error("estimating parse worker bundle failed"));
          });
        });
      },
    },
  };
}

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// The dev server starts once `src/router.tsx` and `src/routes/` exist — see
// AGENTS.md § "First scaffold".
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  // Vault Compare's workers lazy-load the DXF parser and font parser, so they build as module workers.
  worker: { format: "es" as const },
  plugins: [
    nodeClientStubPlugin(),
    pgliteBootstrapPlugin(),
    // Before tanstackStart so /auth/popup never falls through to the SPA.
    authPopupPlugin(),
    // Dev-only /__app-env, read by scripts/check-auth-invariant.mjs.
    appEnvPlugin(),
    // PWA head + ?install=1 tutorial page; runs before Start/Nitro.
    grokPwaPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            // node-server writes .output/server/index.mjs. NITRO_PRESET overrides it.
            preset: process.env.NITRO_PRESET?.trim() || "node-server",
            // Auto-registers server/middleware/* (the PWA install page +
            // manifest + head-tag middleware). Nitro v3 defaults serverDir to
            // false, so removing this silently unwires /?install=1 on deploys.
            serverDir: "./server",
            // Nitro lists tslib as non-bundleable, so traced chunks such as
            // @radix-ui/react-dialog keep `import ... from "tslib"`. The
            // traced package is a symlink under node_modules/.nf3 and its
            // package.json has no index.js. When that entry is missing or
            // the package.json exports are not usable, Node reports
            // "Cannot find package .../node_modules/tslib/index.js" and the
            // process never listens. Bundle tslib into the server chunks.
            noExternals: [/[/\\]node_modules[/\\]tslib([/\\]|$)/],
          }),
          // After nitro() so buildApp "post" runs once .output exists.
          emitEstimatingWorkerPlugin(),
          serverOutputResolvePlugin(),
        ]
      : []),
    viteReact(),
  ],
}));
