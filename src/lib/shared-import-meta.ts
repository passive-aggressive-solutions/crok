/**
 * Shared importer labels and column names. No database and no Node APIs, so the
 * import screen can import this file directly.
 */

export const SHARED_KINDS = [
  "crm_companies",
  "crm_contacts",
  "crm_opportunities",
  "estimate_lines",
  "takeoff_lines",
  "jobs",
  "cost_codes",
  "timesheets",
  "employees",
  "items",
  "candidates",
  "expenses",
  "bom",
] as const;

export type SharedKind = (typeof SHARED_KINDS)[number];

export const SHARED_KIND_LABEL: Record<SharedKind, string> = {
  crm_companies: "CRM companies",
  crm_contacts: "CRM contacts",
  crm_opportunities: "CRM opportunities",
  estimate_lines: "Estimate lines",
  takeoff_lines: "Takeoff lines",
  jobs: "Jobs",
  cost_codes: "Cost codes",
  timesheets: "Timesheets",
  employees: "Employee roster",
  items: "Parts (QuickBooks items)",
  candidates: "Recruit candidates",
  expenses: "Expenses",
  bom: "Assembly BOM",
};

export const SHARED_FORMATS = {
  crok: "CROK / generic CSV",
  qbo: "QuickBooks Online",
  qbd: "QuickBooks Desktop (IIF or CSV)",
  xero: "Xero",
  sage: "Sage 50 / Intacct",
  freshbooks: "FreshBooks",
  wave: "Wave",
  stack: "STACK",
  planswift: "PlanSwift",
  bluebeam: "Bluebeam",
  fishbowl: "Fishbowl",
  katana: "Katana",
  qbtime: "QuickBooks Time",
  procore: "Procore",
  jobnimbus: "JobNimbus",
} as const;

export type SharedFormat = keyof typeof SHARED_FORMATS;

export const SHARED_FORMAT_KEYS = Object.keys(SHARED_FORMATS) as SharedFormat[];

export function sharedSourceFormat(raw: string | null | undefined): SharedFormat | null {
  const s = (raw ?? "").trim().toLowerCase();
  if ((SHARED_FORMAT_KEYS as readonly string[]).includes(s)) return s as SharedFormat;
  return null;
}

export type ImportField = { key: string; label: string; required?: boolean; synonyms: string[] };

const lineFields: ImportField[] = [
  {
    key: "part",
    label: "Part number",
    synonyms: ["part number", "part", "item code", "item", "sku", "label", "cost code", "pn", "product/service", "product"],
  },
  {
    key: "description",
    label: "Description",
    required: true,
    synonyms: ["description", "desc", "item name", "subject", "name", "memo", "details"],
  },
  { key: "qty", label: "Quantity", required: true, synonyms: ["qty", "quantity", "count", "takeoff qty", "qyt"] },
  { key: "unit", label: "Unit", synonyms: ["unit", "uom", "units", "um"] },
  { key: "cost", label: "Unit cost", synonyms: ["unit cost", "cost", "price", "rate", "unit price", "amount"] },
  { key: "section", label: "Section", synonyms: ["section", "division", "phase", "cost type", "category"] },
];

export const SHARED_FIELDS: Record<SharedKind, ImportField[]> = {
  crm_companies: [
    { key: "name", label: "Company", required: true, synonyms: ["company", "company name", "name", "customer", "display name", "contact name", "organisation", "organization"] },
    { key: "phone", label: "Phone", synonyms: ["phone", "phone number", "mobile", "tel"] },
    { key: "website", label: "Website", synonyms: ["website", "web", "url"] },
    { key: "address", label: "Address", synonyms: ["address", "billing address", "street"] },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "memo"] },
  ],
  crm_contacts: [
    { key: "company", label: "Company", required: true, synonyms: ["company", "company name", "customer", "account name", "organisation", "organization"] },
    { key: "name", label: "Name", required: true, synonyms: ["name", "contact", "contact name", "full name", "primary contact", "display name"] },
    { key: "email", label: "Email", synonyms: ["email", "e-mail", "email address"] },
    { key: "phone", label: "Phone", synonyms: ["phone", "mobile", "phone number"] },
    { key: "title", label: "Title", synonyms: ["title", "job title", "position"] },
  ],
  crm_opportunities: [
    { key: "company", label: "Company", required: true, synonyms: ["company", "customer", "account"] },
    { key: "name", label: "Opportunity", required: true, synonyms: ["opportunity", "name", "deal", "job name", "project"] },
    { key: "stage", label: "Stage", synonyms: ["stage", "status", "pipeline"] },
    { key: "amount", label: "Amount", synonyms: ["amount", "value", "total", "price"] },
    { key: "close", label: "Close date", synonyms: ["close date", "close", "expected close", "due date"] },
  ],
  estimate_lines: lineFields,
  takeoff_lines: lineFields,
  jobs: [
    { key: "number", label: "Job number", required: true, synonyms: ["job number", "number", "job no", "job", "project number"] },
    { key: "name", label: "Name", required: true, synonyms: ["name", "job name", "project", "description"] },
    { key: "client", label: "Client", synonyms: ["client", "customer", "company"] },
  ],
  cost_codes: [
    { key: "code", label: "Code", required: true, synonyms: ["code", "cost code", "costcode", "phase", "item"] },
    { key: "description", label: "Description", synonyms: ["description", "name", "desc"] },
  ],
  timesheets: [
    { key: "name", label: "Employee", required: true, synonyms: ["employee", "name", "person", "worker"] },
    { key: "date", label: "Date", required: true, synonyms: ["date", "work date", "day"] },
    { key: "hours", label: "Hours", required: true, synonyms: ["hours", "qty", "time", "duration"] },
    { key: "job", label: "Job", synonyms: ["job", "job number", "project"] },
    { key: "note", label: "Note", synonyms: ["note", "notes", "memo", "description"] },
    { key: "pay", label: "Pay", synonyms: ["pay", "type", "ot", "earning"] },
    { key: "start", label: "Clock in", synonyms: ["clock in", "clockin", "start", "time in", "start time", "in"] },
    { key: "end", label: "Clock out", synonyms: ["clock out", "clockout", "end", "time out", "end time", "out"] },
  ],
  employees: [
    { key: "name", label: "Name", required: true, synonyms: ["name", "employee", "employee name", "full name", "display name"] },
    { key: "email", label: "Email", synonyms: ["email", "e-mail", "email address"] },
    { key: "role", label: "Role", synonyms: ["role", "title", "position"] },
    { key: "rate", label: "Labor rate", synonyms: ["labor rate", "rate", "wage", "hourly", "pay rate", "hour rate"] },
  ],
  items: [
    { key: "name", label: "Name", required: true, synonyms: ["name", "item", "product", "product/service"] },
    { key: "description", label: "Description", synonyms: ["description", "desc", "sales description"] },
    { key: "price", label: "Price", synonyms: ["price", "sales price", "rate"] },
    { key: "cost", label: "Cost", synonyms: ["cost", "purchase cost", "unit cost"] },
  ],
  candidates: [
    { key: "name", label: "Name", required: true, synonyms: ["name", "candidate", "full name", "applicant"] },
    { key: "email", label: "Email", synonyms: ["email", "e-mail", "email address"] },
    { key: "phone", label: "Phone", synonyms: ["phone", "mobile", "phone number"] },
    { key: "resume", label: "Resume file", synonyms: ["resume", "file", "filename", "cv", "attachment"] },
  ],
  expenses: [
    { key: "vendor", label: "Vendor", required: true, synonyms: ["vendor", "payee", "supplier", "merchant", "name"] },
    { key: "amount", label: "Amount", required: true, synonyms: ["amount", "total", "cost", "price"] },
    { key: "date", label: "Date", synonyms: ["date", "spent on", "spent", "txn date"] },
    { key: "code", label: "Cost code", synonyms: ["cost code", "code", "category", "account"] },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "memo", "description"] },
    { key: "receipt", label: "Receipt file", synonyms: ["receipt", "image", "file", "filename", "attachment"] },
  ],
  bom: [
    { key: "assembly", label: "Assembly", required: true, synonyms: ["assembly", "assembly name", "kit", "kit name", "parent", "parent name", "parent description", "folder"] },
    { key: "assemblyPn", label: "Assembly part number", synonyms: ["assembly pn", "kit pn", "parent pn", "parent part", "assembly code", "bom num", "bom number", "bom #", "bomnum"] },
    { key: "component", label: "Component part number", required: true, synonyms: ["component", "component pn", "part number", "part", "pn", "sku", "item code", "child", "child pn", "child part", "label", "ingredient", "ingredient sku"] },
    { key: "qty", label: "Quantity", required: true, synonyms: ["qty", "quantity", "count", "takeoff qty"] },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "comments"] },
  ],
};

/** 1–10 letters, numbers and dashes, and a letter or number first so it fits a job. */
export const COST_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,9}$/;

export type ImportOptions = {
  fieldJobId?: number | null;
  /** Job number, when the screen does not already know the id. */
  jobNumber?: string | null;
  templateName?: string | null;
  projectNumber?: string | null;
  /** Recruit job title the resumes belong to. */
  recruitJob?: string | null;
};

export type ImportActor = {
  userId: string;
  shopId: string;
  role: string;
  isOwner: boolean;
};

export class ImportError extends Error {
  /** Matches the estimating-read journal line. Not a file name. */
  ref?: string;
  detail?: { name: string; message: string; stack: string };
}

/** Shown when a renamed binary would otherwise hit Postgres as "unsupported Unicode escape sequence". */
export const UNREADABLE_TABLE = "This file isn't a readable spreadsheet or CSV.";

/**
 * ImportError stays its own message. A jsonb insert of a NUL (`\\u0000`) is the
 * same unreadable file, not a database failure the shop should see.
 */
export function plainImportError(err: unknown): Error | null {
  if (err instanceof ImportError) return new Error(err.message);
  const message = err instanceof Error ? err.message : "";
  if (/unsupported Unicode escape sequence/i.test(message)) return new Error(UNREADABLE_TABLE);
  return null;
}

/** Owner and Admin only. The server calls this; the screen is not the check. */
export function assertImportAdmin(actor: ImportActor): void {
  const role = actor.role.trim().toLowerCase().replace(/\s+/g, "_");
  if (actor.isOwner || role === "owner" || role === "admin") return;
  throw new ImportError("Only an Owner or Admin can import.");
}
