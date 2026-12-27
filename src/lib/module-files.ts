import { MODULE_REGISTRY, moduleTitle } from "./modules.ts";

/**
 * Which modules persist file bytes, and which only keep database rows.
 * The list is the write-path contract: each `writers` entry is a function that
 * must call the volume gate. Database-only modules are every registry id that
 * is not in this list. Nothing here is a status guess.
 *
 * Dataset leaf names follow knox/crok/<leaf>. `jobs-files` and `ai-files` keep
 * the names already used on the storage host. The assigned storage_volume row
 * is what a write uses; the leaf is what infra creates and what the Volumes
 * screen shows when nothing is assigned.
 */
export type FileWriter = {
  /** Repo path of the function that stores the bytes. */
  file: string;
  /** export name, or the function name when it is not a server function. */
  symbol: string;
};

export type FileModuleSpec = {
  moduleId: string;
  /** Leaf under <pool>/crok/. */
  datasetName: string;
  /** One line for the Volumes screen and the admin error. */
  holds: string;
  writers: readonly FileWriter[];
};

export const FILE_MODULES: readonly FileModuleSpec[] = [
  {
    moduleId: "job",
    datasetName: "jobs-files",
    holds: "Job folder files and the job shelf",
    writers: [
      { file: "src/lib/shelf.ts", symbol: "storeShopFile" },
      { file: "src/lib/field-jobs.ts", symbol: "addJobFilePiece" },
      { file: "src/lib/field-jobs.ts", symbol: "checkInFieldFile" },
      { file: "src/lib/field-jobs.ts", symbol: "checkInFieldFilePiece" },
      { file: "src/lib/industry-seeds.ts", symbol: "storeIndustrySeedOnVolume" },
    ],
  },
  {
    moduleId: "estimate",
    datasetName: "estimate-files",
    holds: "Estimate attachments and bid packets",
    writers: [
      { file: "src/lib/shelf.ts", symbol: "storeShopFile" },
      { file: "src/lib/jobs.ts", symbol: "addAttachment" },
      { file: "src/lib/jobs.ts", symbol: "attachToJob" },
      { file: "src/lib/ingest.ts", symbol: "queueBidBuffer" },
    ],
  },
  {
    moduleId: "expense",
    datasetName: "expense-files",
    holds: "Expense receipt images",
    writers: [
      { file: "src/lib/ingest.ts", symbol: "saveExpenseBuffer" },
      { file: "src/lib/shared-import-modules.ts", symbol: "writeExpense" },
    ],
  },
  {
    moduleId: "local-ai",
    datasetName: "ai-files",
    holds: "Local AI pictures and chat images",
    writers: [
      { file: "src/lib/ai-image.ts", symbol: "pollAiImage" },
      { file: "src/lib/ai-chat.ts", symbol: "sendAiMessage" },
    ],
  },
  {
    moduleId: "recruit",
    datasetName: "recruit-files",
    holds: "Resumes for hiring and the careers site",
    writers: [
      { file: "src/lib/recruit-ats.ts", symbol: "uploadResume" },
      { file: "src/lib/careers.server.ts", symbol: "handleCareersRequest" },
      { file: "src/lib/seeker/profile.server.ts", symbol: "uploadResume" },
      { file: "src/lib/shared-import-modules.ts", symbol: "writeCandidate" },
    ],
  },
  {
    moduleId: "storage",
    datasetName: "storage-files",
    holds: "Knox drops and vault files",
    writers: [
      { file: "src/lib/knox-drop.ts", symbol: "putKnoxDrop" },
      { file: "src/lib/vault.ts", symbol: "uploadVault" },
    ],
  },
  {
    moduleId: "software",
    datasetName: "software-files",
    holds: "Windows and Linux application packages",
    writers: [{ file: "src/lib/software-store.ts", symbol: "acceptSoftwareBytes" }],
  },
  {
    moduleId: "chat",
    datasetName: "chat-files",
    holds: "Files sent in channels and shop threads",
    writers: [{ file: "src/lib/chat-files.ts", symbol: "saveChatAttachment" }],
  },
  {
    moduleId: "engineering",
    datasetName: "engineering-files",
    holds: "Drawing vault files and PDF plots",
    writers: [{ file: "src/lib/engineering/store.ts", symbol: "acceptDrawingBytes" }],
  },
];

const BY_ID = new Map(FILE_MODULES.map((m) => [m.moduleId, m]));

export function fileModule(moduleId: string): FileModuleSpec | undefined {
  return BY_ID.get(moduleId);
}

export function moduleSavesFiles(moduleId: string): boolean {
  return BY_ID.has(moduleId);
}

/** Registry ids that never persist file bytes. Derived, not typed by hand. */
export function databaseOnlyModuleIds(registry: readonly { id: string }[] = MODULE_REGISTRY): string[] {
  return registry.map((m) => m.id).filter((id) => !BY_ID.has(id));
}

export function moduleLabel(moduleId: string): string {
  const mod = MODULE_REGISTRY.find((m) => m.id === moduleId);
  return mod ? moduleTitle(mod) : moduleId;
}

/** On-prem dataset path infra creates for this module. */
export function canonicalDataset(datasetName: string, pool = "knox"): string {
  return `${pool}/crok/${datasetName}`;
}

export function expectedDataset(moduleId: string, pool = "knox", prefix?: string): string {
  const spec = fileModule(moduleId);
  const leaf = spec?.datasetName ?? `${moduleId}-files`;
  const base = prefix?.trim().replace(/\/+$/, "");
  if (base) return `${base}/${leaf}`;
  return canonicalDataset(leaf, pool);
}

/**
 * Shelf rows are one table with two doors. A field job is Job. An estimate
 * attachment has a project and no field job.
 */
export function moduleForShelf(opts: { fieldJobId?: number | null }): "job" | "estimate" {
  return opts.fieldJobId ? "job" : "estimate";
}

/** Receipt and bid rows share `documents`. The kind picks the module. */
export function moduleForDocument(kind: string | null | undefined): "estimate" | "expense" {
  return kind === "bid" ? "estimate" : "expense";
}

/**
 * Disk copies under the attachment directory use these prefixes.
 * Anything else is reported, not guessed into a module.
 */
export function moduleForDiskKey(name: string): "estimate" | "expense" | null {
  const base = name.split(/[/\\]/).pop() ?? name;
  if (base.startsWith("exp-")) return "expense";
  if (base.startsWith("bid-")) return "estimate";
  return null;
}

/** What the person was doing when a shared module refused the write. */
export const KNOX_DROP_FEATURE = "Knox drops";
export const VAULT_FEATURE = "Vault";
export const SANDBOX_FEATURE = "Sandbox";

function whoAndModule(moduleId: string, feature?: string): { who: string; moduleName: string; shared: boolean } {
  const moduleName = moduleLabel(moduleId);
  const who = (feature ?? "").trim() || moduleName;
  return { who, moduleName, shared: who !== moduleName };
}

export function volumeRequiredMessage(moduleId: string, feature?: string, prefix?: string): string {
  const { who, moduleName, shared } = whoAndModule(moduleId, feature);
  const dataset = expectedDataset(moduleId, "knox", prefix);
  const gap = shared
    ? `${who} cannot save a file. The ${moduleName} module has no volume assigned.`
    : `${moduleName} cannot save a file. ${moduleName} has no volume assigned.`;
  return `${gap} An owner maps ${moduleName} to ${dataset} under Company Modules → Volumes before a file can be saved.`;
}

export function volumeNotReadyMessage(moduleId: string, dataset: string, status: string, feature?: string): string {
  const { who, moduleName, shared } = whoAndModule(moduleId, feature);
  const gap = shared
    ? `${who} cannot save a file. The ${moduleName} module is mapped to ${dataset}, which is ${status}.`
    : `${moduleName} cannot save a file. ${moduleName} is mapped to ${dataset}, which is ${status}.`;
  return `${gap} An owner marks that volume adopted or ready under Company Modules → Volumes before a file can be saved.`;
}

export function databaseOnlyMessage(moduleId: string): string {
  return `${moduleLabel(moduleId)} keeps its data in the database. It does not take a volume.`;
}

/** Statuses that can accept bytes. A planned volume is a record, not a disk. */
export const WRITABLE_VOLUME_STATUSES = ["adopted", "ready"] as const;

export function volumeWritable(status: string): boolean {
  return (WRITABLE_VOLUME_STATUSES as readonly string[]).includes(status);
}

/** Company Modules may map a volume only onto a module that saves files. */
export function assertVolumeAssignable(moduleId: string): void {
  if (!moduleSavesFiles(moduleId)) throw new Error(databaseOnlyMessage(moduleId));
}
