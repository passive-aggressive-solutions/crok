/**
 * Rules for `crok admin create-test-shop` and `remove-test-shop`.
 * No database and no password file. The service in test-shop.ts applies them.
 */
import { randomBytes } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { defaultRankFor } from "./contract-review-core.ts";
import { hashEmail, passwordProblem } from "./auth/reset-core.ts";
import {
  PLAIN_ESTIMATE_NUMBER_FORMAT,
  estimateYear,
  formatEstimateNumber,
} from "./estimate-number-core.ts";
import { companyProblem } from "./setup-interview-core.ts";

export const TEST_SHOP_TAG = "test-shop";
export const TEST_SHOP_EMAIL_DOMAIN = "example.test";
export const TEST_SHOP_PASSWORD_DIR = "/etc/crok/test-shops";
export const TEST_SHOP_PASSWORD_MODE = 0o600;

const PROD_MARKS = new Set(["prod", "production"]);
const STAGING_MARKS = new Set(["staging"]);
const PROD_HOSTS = new Set(["crok.us.com", "estimate.crok.us.com"]);

export type AccessLevel = "none" | "view" | "edit" | "admin";

export type TestShopSeat = {
  key: "owner" | "chief" | "pm" | "employee";
  local: string;
  role: string;
  label: string;
  name: string;
  system: boolean;
};

/** One account each. Owner/Admin is the owner seat (full admin access). */
export const TEST_SHOP_SEATS: readonly TestShopSeat[] = [
  { key: "owner", local: "owner", role: "owner", label: "Owner", name: "Sample Owner", system: true },
  { key: "chief", local: "chief", role: "chief_estimator", label: "Chief Estimator", name: "Sample Chief", system: true },
  { key: "pm", local: "pm", role: "project_manager", label: "Project Manager", name: "Sample PM", system: false },
  { key: "employee", local: "employee", role: "employee", label: "Employee", name: "Sample Employee", system: false },
];

/** Admin exists as a role. The owner account is the Owner/Admin user. */
export const TEST_SHOP_EXTRA_ROLES = [{ role: "admin", label: "Admin", system: true }] as const;

const VIEWER: Record<string, AccessLevel> = {
  estimate: "view",
  job: "view",
  time: "edit",
  labor: "view",
  recruit: "none",
  account: "none",
  report: "view",
  expense: "none",
  material: "none",
  manufacture: "none",
  storage: "none",
  chat: "edit",
  mail: "none",
  surveys: "edit",
  banners: "edit",
  crok: "none",
};

const PARTIAL: Record<string, Record<string, AccessLevel>> = {
  admin: {
    estimate: "edit",
    job: "edit",
    time: "edit",
    labor: "edit",
    recruit: "edit",
    account: "edit",
    report: "edit",
    expense: "edit",
    material: "edit",
    manufacture: "edit",
    storage: "edit",
    chat: "edit",
    mail: "edit",
    surveys: "edit",
    banners: "edit",
    engineering: "admin",
    crok: "none",
  },
  chief_estimator: {
    estimate: "admin",
    job: "edit",
    time: "edit",
    labor: "view",
    recruit: "none",
    account: "none",
    report: "view",
    expense: "none",
    material: "admin",
    manufacture: "edit",
    storage: "view",
    chat: "edit",
    mail: "none",
    surveys: "edit",
    banners: "edit",
    crok: "none",
  },
  project_manager: {
    ...VIEWER,
    estimate: "edit",
    job: "admin",
    labor: "edit",
    expense: "edit",
    storage: "edit",
  },
  employee: { ...VIEWER },
};

export type TestShopDecision =
  | { ok: true }
  | { ok: false; code: "refused_production" | "refused_unmarked"; message: string };

type Env = Record<string, string | undefined>;

function mark(value: string | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

function hostOf(value: string | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Production refuses, including when CROK_ALLOW_TEST_SHOPS=1.
 * Staging (CROK_ENVIRONMENT or CROK_DEPLOY_ENV) is allowed.
 * An unmarked host needs CROK_ALLOW_TEST_SHOPS=1.
 */
export function testShopDecision(env: Env): TestShopDecision {
  const environment = mark(env.CROK_ENVIRONMENT);
  const deploy = mark(env.CROK_DEPLOY_ENV);
  const hosts = [hostOf(env.CROK_PUBLIC_URL), hostOf(env.BETTER_AUTH_URL)];
  const production =
    PROD_MARKS.has(environment) ||
    PROD_MARKS.has(deploy) ||
    hosts.some((host) => PROD_HOSTS.has(host));
  if (production) {
    return {
      ok: false,
      code: "refused_production",
      message:
        "Refusing test shop: this CROK instance is production. Test shops run only on a staging host.",
    };
  }
  if (STAGING_MARKS.has(environment) || STAGING_MARKS.has(deploy)) return { ok: true };
  if (String(env.CROK_ALLOW_TEST_SHOPS ?? "").trim() === "1") return { ok: true };
  return {
    ok: false,
    code: "refused_unmarked",
    message:
      "Refusing test shop: this instance is not marked non-production. Set CROK_ENVIRONMENT=staging or CROK_DEPLOY_ENV=staging, or set CROK_ALLOW_TEST_SHOPS=1 on a host that is not production.",
  };
}

export function prefixProblem(prefix: string): string | null {
  const value = prefix.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(value)) {
    return "Pass --email-prefix with 1 to 32 letters, numbers, or hyphens. It cannot start or end with a hyphen.";
  }
  return null;
}

export function testShopNameProblem(name: string): string | null {
  return companyProblem(name);
}

export function normalizePrefix(prefix: string): string {
  return prefix.trim().toLowerCase();
}

export function testShopEmail(prefix: string, local: string): string {
  return `${normalizePrefix(prefix)}+${local}@${TEST_SHOP_EMAIL_DOMAIN}`;
}

export function accessForRole(role: string, moduleIds: readonly string[]): Record<string, AccessLevel> {
  if (role === "owner") {
    return Object.fromEntries(moduleIds.map((id) => [id, "admin"])) as Record<string, AccessLevel>;
  }
  const partial = PARTIAL[role] ?? {};
  const out: Record<string, AccessLevel> = {};
  for (const id of moduleIds) out[id] = partial[id] ?? "none";
  return out;
}

export function roleRank(slug: string, label: string): number | null {
  return defaultRankFor(slug, label);
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%*+-_";

/** A password passwordProblem accepts, and that does not contain the email name. */
export function strongPassword(email: string, draw: (size: number) => Buffer = randomBytes): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = draw(24);
    let password = "";
    for (let i = 0; i < 24; i++) password += ALPHABET[raw[i]! % ALPHABET.length];
    if (!passwordProblem(password, email)) return password;
  }
  throw new Error("Could not generate a password.");
}

export function sampleNumbers(now = new Date()): { year: number; estimateNumber: string; jobNumber: string } {
  const year = estimateYear(now);
  const number = formatEstimateNumber(PLAIN_ESTIMATE_NUMBER_FORMAT, 1, year);
  return { year, estimateNumber: number, jobNumber: number };
}

export function testShopSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "shop";
}

export function testShopPasswordPath(dir: string, name: string, shopId: string): string {
  const file = `${testShopSlug(name)}-${hashEmail(name).slice(0, 8)}-${shopId}.credentials`;
  return join(dir, file);
}

export function credentialFileBody(input: {
  name: string;
  shopId: string;
  rows: { key: string; name: string; email: string; password: string }[];
}): string {
  const lines = [
    "CROK test shop credentials",
    `shop: ${input.name}`,
    `shop_id: ${input.shopId}`,
    "mode 0600. This file is the only copy of these passwords.",
    "",
    "role\tname\temail\tpassword",
  ];
  for (const row of input.rows) lines.push([row.key, row.name, row.email, row.password].join("\t"));
  return `${lines.join("\n")}\n`;
}

/** True when `file` is a path inside `dir` and not the directory itself. */
export function passwordFileInside(file: string, dir: string): boolean {
  const root = resolve(dir);
  const target = resolve(file);
  return target.startsWith(root + sep);
}

export class TestShopError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "TestShopError";
    this.code = code;
  }
}
