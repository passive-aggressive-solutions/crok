/**
 * Public module list for the signed-out landing page.
 * Titles, status, and summaries come from MODULE_REGISTRY so a status change
 * in the registry shows up here without a second list.
 */
import {
  MODULE_REGISTRY,
  MODULE_STATUS_LABEL,
  isOpenStatus,
  moduleTitle,
  type AppModule,
  type ModuleStatus,
} from "./modules.ts";

/**
 * Work order, then the tools. Ids only. me / CROKPIT / diagnostics stay off
 * this page: they are a person's home or owner tools, not a public capability.
 */
/** Public careers host. Must match DEFAULT_CAREERS_HOST in careers-core.ts. */
export const PUBLIC_CAREERS_HOST = "careers.crok.us.com";

export const MARKETING_MODULE_IDS = [
  "crm",
  "recruit",
  "estimate",
  "job",
  "manufacture",
  "receiving",
  "shipping",
  "labor",
  "time",
  "expense",
  "material",
  "account",
  "report",
  "storage",
  "apps",
  "chat",
  "mail",
  "local-ai",
  "windows",
  "engineering",
] as const;

export type PublicModuleStatus = "Live" | "Beta" | "Not open";

/** The three words the public page uses. Live and Beta match the registry; anything closed is Not open. */
export function publicStatusLabel(status: ModuleStatus): PublicModuleStatus {
  if (status === "live") return "Live";
  if (status === "beta") return "Beta";
  return "Not open";
}

export type PublicModule = {
  id: string;
  title: string;
  status: ModuleStatus;
  statusLabel: PublicModuleStatus;
  /** Registry label, so a test can show we did not rename Live/Beta. */
  registryLabel: string;
  summary: string;
  open: boolean;
};

export function publicModules(registry: readonly AppModule[] = MODULE_REGISTRY): PublicModule[] {
  const byId = new Map(registry.map((mod) => [mod.id, mod]));
  const out: PublicModule[] = [];
  for (const id of MARKETING_MODULE_IDS) {
    const mod = byId.get(id);
    if (!mod) continue;
    const status = mod.status;
    out.push({
      id: mod.id,
      title: moduleTitle(mod),
      status,
      statusLabel: publicStatusLabel(status),
      registryLabel: MODULE_STATUS_LABEL[status],
      summary: (mod.summary || mod.blurb || "").trim(),
      open: isOpenStatus(status) && Boolean(mod.to),
    });
  }
  return out;
}
