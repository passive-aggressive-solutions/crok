/**
 * Rules for an industry demo: which industries exist, how long a copy lives,
 * who may be emailed, and how many signups one address or network may start.
 * No database. A new industry is another definition plus one line in the registry.
 */

export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const DEMO_DAYS = 14;
export const DEMO_SIGNUP_HOURS = 24;

/**
 * Most industry-demo companies that may be alive at once (`expires_at` still ahead).
 * Each copy is removed DEMO_DAYS after it is created. The daily demo-wipe frees a slot.
 * 50 is the install ceiling: a sales week of private copies, not an open-ended seed farm.
 * Checked before the confirmation email is sent, and again before the company rows are inserted.
 */
export const DEMO_LIVE_CAP = 50;

/** Arbitrary transaction lock so two confirmations cannot both pass the live count. Not a migration. */
export const DEMO_LIVE_LOCK = 48140183;

export const DEMO_RATE = {
  signupPerEmailPerDay: 3,
  signupPerIpPerHour: 5,
  signupPerIpPerDay: 20,
  activeCopiesPerEmail: 1,
  activeCopiesPerIp: 3,
  liveCap: DEMO_LIVE_CAP,
} as const;

export type DemoRateCounts = {
  emailDay: number;
  ipHour: number;
  ipDay: number;
  activeEmail: number;
  activeIp: number;
  liveTotal: number;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * One mailbox for plus-addressing. `ada+demo@shop.test` and `ada@shop.test` are the same signup.
 * The tag after the first `+` in the local part is dropped. An empty local part is refused.
 */
export function foldPlusAddress(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at <= 0) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const plus = local.indexOf("+");
  const base = plus === -1 ? local : local.slice(0, plus);
  if (!base || !domain) return null;
  return `${base}@${domain}`;
}

export function cleanDemoEmail(email: string): string | null {
  const value = email.trim().toLowerCase();
  if (!EMAIL_RE.test(value) || value.length > 254) return null;
  const folded = foldPlusAddress(value);
  if (!folded || folded.length > 254 || !EMAIL_RE.test(folded)) return null;
  return folded;
}

export function cleanDemoName(name: string): string | null {
  const value = name.trim().replace(/\s+/g, " ");
  if (value.length < 2 || value.length > 80) return null;
  return value;
}

/** Shop id for this prospect and industry. The same person always gets the same id. */
export function demoShopId(industryId: string, userId: string): string {
  const slug = industryId.replace(/[^a-z0-9]+/gi, "").slice(0, 8).toLowerCase();
  const body = userId.replace(/[^a-z0-9]/gi, "").slice(0, 24).toLowerCase();
  return `d${slug}${body}`;
}

export function demoDaysLeft(expiresAt: Date, now: Date): number {
  const ms = expiresAt.getTime() - now.getTime();
  if (ms <= 0) return 0;
  return Math.ceil(ms / 86_400_000);
}

export function demoDaysLabel(days: number): string {
  if (days <= 0) return "This demo is removed today.";
  if (days === 1) return "1 day left";
  return `${days} days left`;
}

/** Why this signup must wait, or null when it may proceed. */
export function demoRateRefusal(counts: DemoRateCounts, limits = DEMO_RATE): string | null {
  if (counts.liveTotal >= limits.liveCap) {
    return "The demo is full right now. Try again after a company is removed.";
  }
  if (counts.activeEmail >= limits.activeCopiesPerEmail) {
    return "This email already has a demo company. Sign in to open it.";
  }
  if (counts.activeIp >= limits.activeCopiesPerIp) {
    return "Too many demo companies have been opened from this network.";
  }
  if (counts.emailDay >= limits.signupPerEmailPerDay) {
    return "This email has been used too many times today. Try again tomorrow.";
  }
  if (counts.ipHour >= limits.signupPerIpPerHour || counts.ipDay >= limits.signupPerIpPerDay) {
    return "Too many demo signups from this network. Try again later.";
  }
  return null;
}

/**
 * A demo company may email only the verified address that opened it.
 * Any other shop is unchanged. A missing owner means this send is not from a demo.
 */
export function demoRecipientAllowed(ownerEmail: string | null | undefined, to: string): { ok: true } | { ok: false; reason: string } {
  if (!ownerEmail) return { ok: true };
  const want = ownerEmail.trim().toLowerCase();
  const list = to
    .split(/[,;]/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 1 && list[0] === want) return { ok: true };
  return { ok: false, reason: "A demo company can only email the person who opened it." };
}

export function demoRecipientsAllowed(
  ownerEmail: string | null | undefined,
  addresses: readonly string[],
): { ok: true } | { ok: false; reason: string } {
  if (!ownerEmail) return { ok: true };
  const joined = addresses.map((a) => a.trim()).filter(Boolean).join(", ");
  return demoRecipientAllowed(ownerEmail, joined);
}

/**
 * The seed writes the in-memory definition. It does not read a shop to copy it.
 * An update is only the bid flag on a row this seed just inserted.
 */
export function assertDemoSeedWrite(sql: string): void {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, "").trim();
  if (/\bselect\b/i.test(text)) throw new Error("The demo seed does not read company tables.");
  if (!/^(insert|update)\b/i.test(text)) throw new Error("The demo seed only inserts rows.");
}

export function markedUp(direct: number, markup: { overhead: number; profit: number; tax: number }): number {
  const v = direct * (1 + markup.overhead) * (1 + markup.profit) * (1 + markup.tax);
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

export function lineDirect(lines: readonly { qty: number; unitCost: number }[]): number {
  const sum = lines.reduce((n, line) => n + line.qty * line.unitCost, 0);
  return Math.round((sum + Number.EPSILON) * 100) / 100;
}

export type DemoOffice = {
  code: string;
  name: string;
  main: boolean;
  address: string;
  city: string;
  region: string;
  postal: string;
  phone: string;
};

export type DemoPerson = {
  key: string;
  name: string;
  email: string;
  role: string;
  title: string;
  office: string;
  manager: boolean;
};

export type DemoPart = {
  partNumber: string;
  description: string;
  partType: string;
  unitCost: number;
  listPrice: number;
  uom: string;
};

export type DemoAssembly = {
  partNumber: string;
  description: string;
  members: { partNumber: string; qty: number }[];
};

export type DemoTab = {
  section: "Labor" | "Equipment" | "Subcontract";
  code: string;
  name: string;
  uom: string;
  unitCost: number;
};

export type DemoClient = {
  key: string;
  name: string;
  kind: "customer" | "prospect";
  phone: string;
  address: string;
};

export type DemoLine = {
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
};

export type DemoEstimate = {
  number: string;
  seq: number;
  name: string;
  clientKey: string;
  description: string;
  stage: "draft" | "published" | "pending" | "accepted";
  lines: DemoLine[];
  /** Set when this estimate was accepted and opened as a job. */
  jobNumber?: string;
  jobName?: string;
};

export type DemoTime = {
  jobNumber: string;
  workDate: string;
  hours: number;
  note: string;
};

export type DemoPurchaseLine = {
  partNumber: string;
  qty: number;
  costCode: string;
};

export type DemoPurchase = {
  jobNumber: string;
  status: "requested" | "ordered" | "closed";
  vendor: string;
  note: string;
  lines: DemoPurchaseLine[];
};

export type IndustryDemo = {
  id: string;
  label: string;
  blurb: string;
  fieldIndustry: string;
  companyName: string;
  termsTitle: string;
  termsBody: string;
  offices: DemoOffice[];
  /** The person with key "prospect" is replaced by the verified account. */
  people: DemoPerson[];
  parts: DemoPart[];
  assemblies: DemoAssembly[];
  tabs: DemoTab[];
  costCodes: { code: string; description: string }[];
  clients: DemoClient[];
  markup: { overhead: number; profit: number; tax: number };
  estimates: DemoEstimate[];
  time: DemoTime[];
  purchases: DemoPurchase[];
};

export type IndustryDemoCounts = {
  offices: number;
  employees: number;
  clients: number;
  parts: number;
  assemblies: number;
  assemblyMembers: number;
  labor: number;
  equipment: number;
  subcontract: number;
  costCodes: number;
  estimates: number;
  draft: number;
  published: number;
  pending: number;
  accepted: number;
  jobs: number;
  timeEntries: number;
  purchases: number;
};

export function industryDemoCounts(demo: IndustryDemo): IndustryDemoCounts {
  const stage = (name: DemoEstimate["stage"]) => demo.estimates.filter((row) => row.stage === name).length;
  return {
    offices: demo.offices.length,
    employees: demo.people.length,
    clients: demo.clients.length,
    parts: demo.parts.length,
    assemblies: demo.assemblies.length,
    assemblyMembers: demo.assemblies.reduce((n, row) => n + row.members.length, 0),
    labor: demo.tabs.filter((row) => row.section === "Labor").length,
    equipment: demo.tabs.filter((row) => row.section === "Equipment").length,
    subcontract: demo.tabs.filter((row) => row.section === "Subcontract").length,
    costCodes: demo.costCodes.length,
    estimates: demo.estimates.length,
    draft: stage("draft"),
    published: stage("published"),
    pending: stage("pending"),
    accepted: stage("accepted"),
    jobs: demo.estimates.filter((row) => row.jobNumber).length,
    timeEntries: demo.time.length,
    purchases: demo.purchases.length,
  };
}
