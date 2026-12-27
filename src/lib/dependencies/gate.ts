/**
 * Which request is which module. Pages use this for the friendly message.
 * API paths use it for the 503. Diagnostics and Settings stay open so a
 * module can be turned back on.
 */
import { MODULE_REGISTRY } from "../modules.ts";

const API_RULES: { test: RegExp; moduleId: string }[] = [
  { test: /^\/api\/ai-chat-stream(?:\/|$)/, moduleId: "local-ai" },
  { test: /^\/api\/gpu-queue(?:\/|$)/, moduleId: "local-ai" },
  { test: /^\/api\/rtc\/token(?:\/|$)/, moduleId: "chat" },
  { test: /^\/api\/ice(?:\/|$)/, moduleId: "chat" },
  { test: /^\/api\/call-ring(?:\/|$)/, moduleId: "chat" },
  { test: /^\/api\/chat-file(?:\/|$)/, moduleId: "chat" },
  { test: /^\/api\/drawing-file(?:\/|$)/, moduleId: "engineering" },
  { test: /^\/api\/chat-live(?:\/|$)/, moduleId: "chat" },
  { test: /^\/api\/windows\/launch(?:\/|$)/, moduleId: "windows" },
  { test: /^\/api\/windows\/tunnel(?:\/|$)/, moduleId: "windows" },
  { test: /^\/api\/software-file(?:\/|$)/, moduleId: "software" },
  { test: /^\/api\/company-map-tiles(?:\/|$)/, moduleId: "company-map" },
  { test: /^\/api\/feedback-file(?:\/|$)/, moduleId: "feedback" },
  { test: /^\/api\/approval-file(?:\/|$)/, moduleId: "approvals" },
  { test: /^\/api\/acct-file(?:\/|$)/, moduleId: "account" },
  { test: /^\/api\/letterhead-logo(?:\/|$)/, moduleId: "estimate" },
  { test: /^\/api\/accred-logo(?:\/|$)/, moduleId: "estimate" },
  { test: /^\/api\/note-image(?:\/|$)/, moduleId: "estimate" },
  { test: /^\/api\/v1\/estimating(?:\/|$)/, moduleId: "estimate" },
  { test: /^\/api\/company-export(?:\/|$)/, moduleId: "crok" },
  { test: /^\/api\/weather(?:\/|$)/, moduleId: "me" },
];

/**
 * API routes that stay up while a module is offline: sign-in, device ingest,
 * cron, the header patch notice, and the calls an admin needs in order to
 * bring a service back.
 */
export const API_EXEMPT = [
  "src/routes/api/auth/$.ts",
  "src/routes/api/health.ts",
  "src/routes/api/ingest.ts",
  "src/routes/api/ups.ts",
  "src/routes/api/telemetry-prune.ts",
  "src/routes/api/price-cutover.ts",
  "src/routes/api/pid-step.ts",
  "src/routes/api/recruit-scan.ts",
  "src/routes/api/seeker-sweep.ts",
  "src/routes/api/knox-sweep.ts",
  "src/routes/api/demo-wipe.ts",
  "src/routes/api/e2e-touch.ts",
  "src/routes/api/deploy-events.ts",
  "src/routes/api/forgejo-webhook.ts",
  "src/routes/api/pipeline-live.ts",
  "src/routes/api/pipeline-peer.ts",
  "src/routes/api/pipeline-runner-status.ts",
  "src/routes/api/edgekit-queue.ts",
  "src/routes/api/gpu.ts",
  "src/routes/api/volume-agent.ts",
  "src/routes/api/storage-usage.ts",
  "src/routes/api/job-feed.ts",
  "src/routes/api/coder-runner.ts",
  "src/routes/api/helper-ask.ts",
  "src/routes/api/shell-notices.ts",
  "src/routes/api/mail-oauth.microsoft.callback.ts",
] as const;

export function moduleForApiPath(pathname: string): string | null {
  const path = (pathname || "/").split("?")[0] || "/";
  for (const rule of API_RULES) {
    if (rule.test.test(path)) return rule.moduleId;
  }
  return null;
}

/** Screen to close. Null keeps the shell, Diagnostics, and Settings. */
export function moduleIdForHold(pathname: string): string | null {
  const path = pathname || "/";
  if (path.startsWith("/diagnostics") || path.startsWith("/settings")) return null;
  if (path.startsWith("/apps/windows")) return "windows";
  if (path.startsWith("/apps/local-ai")) return "local-ai";
  if (path.startsWith("/apps/software")) return "software";
  if (path.startsWith("/apps/company-map")) return "company-map";
  if (path.startsWith("/apps")) return "apps";
  if (path.startsWith("/approvals")) return "approvals";
  if (path.startsWith("/feedback")) return "feedback";
  if (path.startsWith("/chat")) return "chat";
  if (path === "/me/inbox" || path.startsWith("/me/inbox/") || path.startsWith("/me/mail")) return "mail";
  if (path === "/me" || path.startsWith("/me/") || path.startsWith("/cubby")) return "me";
  if (path.startsWith("/storage")) return "storage";
  if (path.startsWith("/desk") || path.startsWith("/manage")) return "crok";
  if (path.startsWith("/field")) return "job";
  if (path.startsWith("/time")) return "time";
  if (path.startsWith("/labor")) return "labor";
  if (path.startsWith("/reports")) return "report";
  if (path.startsWith("/account") || path === "/import" || path.startsWith("/import/")) return "account";
  if (path.startsWith("/expense")) return "expense";
  if (path === "/purchasing" || path.startsWith("/purchasing/")) return "material";
  if (path === "/crm" || path.startsWith("/crm/")) return "crm";
  if (path === "/surveys" || path.startsWith("/surveys/")) return "surveys";
  if (path === "/banners" || path.startsWith("/banners/")) return "banners";
  if (path === "/recruit" || path.startsWith("/recruit/")) return "recruit";
  if (path === "/engineering" || path.startsWith("/engineering/")) return "engineering";
  if (path === "/manufacture" || path.startsWith("/manufacture/")) return "manufacture";
  if (path === "/receiving" || path.startsWith("/receiving/")) return "receiving";
  if (path === "/shipping" || path.startsWith("/shipping/")) return "shipping";
  if (
    path.startsWith("/print-options") ||
    path.startsWith("/estimates") ||
    path.startsWith("/jobs") ||
    path === "/new" ||
    path.startsWith("/print") ||
    path.startsWith("/terms") ||
    path.startsWith("/parts") ||
    path.startsWith("/assemblies") ||
    path.startsWith("/material") ||
    path.startsWith("/scorecards") ||
    path.startsWith("/lists")
  ) {
    return "estimate";
  }
  return null;
}

export function knownModuleId(id: string): boolean {
  return MODULE_REGISTRY.some((mod) => mod.id === id);
}
