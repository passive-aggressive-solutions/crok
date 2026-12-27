/**
 * System import pieces the screen and the server both use.
 * No Node or spreadsheet imports here, so the browser bundle stays small.
 */

export const IMPORT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const IMPORT_TOTAL_MAX_BYTES = 40 * 1024 * 1024;
export const IMPORT_FILES_PER_CALL = 12;
export const SYSTEM_IMPORT_ACTION = "system.import" as const;
export const IMPORT_ACCEPT = ".xlsx,.xlsm,.xls,.ods,.csv,.tsv,.txt,.md,.json";

export type FileKind = "spreadsheet" | "table" | "document" | "other";
export type Risk = "low" | "medium" | "high";
export type AutonomyLevel = "supervised" | "guided" | "delegated";
/**
 * What kind of change a task is. Coder autonomy levels key on this, so a
 * later change can let some categories run with less review. Until then every
 * task record keeps approval_required = true.
 */
export const AUTONOMY_CATEGORIES = ["cosmetic", "data-model", "calculation", "workflow", "integration"] as const;
export type AutonomyCategory = (typeof AUTONOMY_CATEGORIES)[number];

export type InterviewQuestion = { id: string; label: string; hint: string; lines: boolean };

export const INTERVIEW: readonly InterviewQuestion[] = [
  { id: "summary", label: "What does the business do, and for whom?", hint: "One or two sentences.", lines: false },
  { id: "records", label: "What do you keep track of?", hint: "One per line: customers, orders, appointments, products, invoices…", lines: true },
  { id: "workflow", label: "How does the work flow, from first contact to getting paid?", hint: "One step per line, in order.", lines: true },
  { id: "roles", label: "Who does what?", hint: "One per line, as Role: duties. Example: Front desk: books visits, takes payment", lines: true },
  { id: "calculations", label: "Which numbers does the business work out?", hint: "One per line, as Name = formula. Example: Price = Minutes / 60 * Hourly rate", lines: true },
  { id: "pain", label: "What is slow, error-prone, or typed twice today?", hint: "Optional.", lines: false },
  { id: "autonomy", label: "How much may the coder do before someone reviews it?", hint: "supervised, guided, or delegated.", lines: false },
];

export type InterviewAnswers = Record<string, string>;

export type ModelEntity = {
  id: string;
  name: string;
  description: string;
  fields: { name: string; type: "text" | "number" | "money" | "date" | "boolean" | "choice"; required: boolean }[];
  sources: string[];
};

export type BusinessModelView = {
  version: 1;
  business: { name: string; summary: string };
  entities: ModelEntity[];
  workflows: { id: string; name: string; steps: { name: string; role: string; entity: string }[] }[];
  roles: { id: string; name: string; duties: string[] }[];
  calculations: { id: string; name: string; expression: string; inputs: string[]; source: string }[];
  autonomyLevel: AutonomyLevel;
  openQuestions: string[];
};

export type ImportSummary = {
  id: string;
  name: string;
  status: string;
  synthetic: boolean;
  createdAt: string;
  fileCount: number;
  modelVersion: number;
  modelStatus: string;
  taskCount: number;
};

export type ImportFileView = { id: string; filename: string; kind: FileKind; byteSize: number; sha256: string; addedAt: string };

export type TaskRecordView = {
  id: string;
  seq: number;
  key: string;
  title: string;
  goal: string;
  fileAreas: string[];
  acceptance: string[];
  risk: Risk;
  autonomyCategory: AutonomyCategory;
  approvalRequired: boolean;
  dependsOn: string[];
  status: string;
  coderJobId: string;
};

export type ImportDetail = {
  id: string;
  name: string;
  status: string;
  synthetic: boolean;
  answers: InterviewAnswers;
  files: ImportFileView[];
  model: null | {
    id: string;
    version: number;
    source: "local-model" | "rules";
    modelName: string;
    note: string;
    status: string;
    model: BusinessModelView;
  };
  tasks: TaskRecordView[];
  events: { kind: string; detail: string; at: string }[];
};

export type ImportDeskView = { ready: boolean; imports: ImportSummary[] };
