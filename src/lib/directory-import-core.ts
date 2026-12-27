/**
 * CSV and LDIF rows for the CROK directory.
 * Password attributes are dropped and never returned.
 * Install-owner and developer addresses are refused, not only the owner and developer role labels.
 */
import { protectedShopEmails, refuseProtectedShopEmail } from "./shop.ts";

export type DirectoryPerson = {
  name: string;
  email: string;
  role: string;
  windowsLogin: string;
  licenseSeat: string;
};

export type DirectoryPlan = {
  add: DirectoryPerson[];
  update: DirectoryPerson[];
  skipped: number;
};

export type RowQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

const SECRET_ATTR = /^(userpassword|unicodepwd|sambantpassword|password|pwd|user_password)$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const HEADER: Record<string, "name" | "email" | "given" | "family" | "role" | "login" | "license"> = {
  name: "name",
  displayname: "name",
  cn: "name",
  fullname: "name",
  "full name": "name",
  email: "email",
  mail: "email",
  "e-mail": "email",
  emailaddress: "email",
  "email address": "email",
  givenname: "given",
  "given name": "given",
  firstname: "given",
  "first name": "given",
  sn: "family",
  surname: "family",
  lastname: "family",
  "last name": "family",
  role: "role",
  membership: "role",
  employeetype: "role",
  crokrole: "role",
  windows_login: "login",
  windowslogin: "login",
  login: "login",
  uid: "login",
  samaccountname: "login",
  license_seat: "license",
  license: "license",
  microsoft_license: "license",
  microsoftlicense: "license",
  croklicenseseat: "license",
};

function clean(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max);
}

function personName(value: string, email: string): string {
  const stripped = clean(value, 120).replace(/^[=+\-@]+/, "");
  if (stripped) return stripped;
  return email.split("@")[0] || "New person";
}

const ROLE_RANK = ["viewer", "estimator", "chief_estimator", "it", "it_admin", "admin"];

/** Lowest shop access in the allowed set. Viewer when the shop offers it. */
export function lowestDirectoryRole(allowed: readonly string[]): string {
  for (const role of ROLE_RANK) {
    if (allowed.includes(role)) return role;
  }
  return allowed.find((role) => role !== "owner" && role !== "developer") ?? "";
}

export function directoryRole(raw: string, allowed: readonly string[]): string {
  const role = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const fallback = lowestDirectoryRole(allowed);
  if (role === "owner" || role === "developer") return fallback;
  if (role && allowed.includes(role)) return role;
  return fallback;
}

function headerKey(name: string): string {
  return name.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

function mapHeader(name: string): (typeof HEADER)[string] | "drop" | "" {
  const raw = name.trim().toLowerCase();
  const compact = raw.replace(/[\s_-]+/g, "");
  if (SECRET_ATTR.test(compact) || SECRET_ATTR.test(raw)) return "drop";
  const spaced = headerKey(name).replace(/ /g, "");
  return HEADER[raw] || HEADER[headerKey(name)] || HEADER[spaced] || HEADER[compact] || "";
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function fromCsv(text: string, allowed: readonly string[]): DirectoryPerson[] {
  const raw = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = raw.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map(mapHeader);
  if (!headers.includes("email")) return [];
  const people: DirectoryPerson[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const bag: Partial<Record<"name" | "email" | "given" | "family" | "role" | "login" | "license", string>> = {};
    headers.forEach((key, index) => {
      if (!key || key === "drop") return;
      bag[key] = cols[index] ?? "";
    });
    const email = clean(bag.email || "", 320).toLowerCase();
    if (!EMAIL.test(email)) continue;
    const name = personName(bag.name || `${bag.given || ""} ${bag.family || ""}`, email);
    const role = directoryRole(bag.role || "", allowed);
    if (!role) continue;
    people.push({
      name,
      email,
      role,
      windowsLogin: clean(bag.login || "", 32),
      licenseSeat: clean(bag.license || "", 80),
    });
  }
  return people;
}

function ldifValue(raw: string): string {
  if (raw.startsWith(":")) {
    try {
      return Buffer.from(raw.slice(1).trim(), "base64").toString("utf8");
    } catch {
      return "";
    }
  }
  return raw.trim();
}

function fromLdif(text: string, allowed: readonly string[]): DirectoryPerson[] {
  const raw = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const records = raw.split(/\n[ \t]*\n/);
  const people: DirectoryPerson[] = [];
  for (const record of records) {
    const rawAttrs = new Map<string, string>();
    let last = "";
    for (const line of record.split("\n")) {
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith(" ") || line.startsWith("\t")) {
        if (last && !SECRET_ATTR.test(last)) rawAttrs.set(last, `${rawAttrs.get(last) || ""}${line.slice(1)}`);
        continue;
      }
      const cut = line.indexOf(":");
      if (cut <= 0) continue;
      const attr = line.slice(0, cut).trim();
      last = attr.toLowerCase();
      if (SECRET_ATTR.test(attr)) continue;
      rawAttrs.set(last, line.slice(cut + 1));
    }
    const attrs = new Map<string, string>();
    for (const [key, value] of rawAttrs) attrs.set(key, ldifValue(value));
    const email = clean(attrs.get("mail") || "", 320).toLowerCase();
    if (!EMAIL.test(email)) continue;
    const name = personName(
      attrs.get("displayname") || attrs.get("cn") || `${attrs.get("givenname") || ""} ${attrs.get("sn") || ""}`,
      email,
    );
    const role = directoryRole(attrs.get("employeetype") || attrs.get("crokrole") || "", allowed);
    if (!role) continue;
    people.push({
      name,
      email,
      role,
      windowsLogin: clean(attrs.get("uid") || attrs.get("samaccountname") || "", 32),
      licenseSeat: clean(attrs.get("croklicenseseat") || attrs.get("microsoftlicense") || "", 80),
    });
  }
  return people;
}

export function parseDirectoryFile(filename: string, text: string, allowed: readonly string[]): DirectoryPerson[] {
  const ext = filename.trim().toLowerCase().split(".").pop() || "";
  if (ext === "csv") return fromCsv(text, allowed);
  if (ext === "ldif" || ext === "ldi") return fromLdif(text, allowed);
  return [];
}

/** First install-owner or developer address in the file, or null when every row may be added. */
export function directoryProtectedRefusal(
  rows: readonly { email: string }[],
  protectedEmails: readonly string[] = protectedShopEmails(),
): string | null {
  for (const row of rows) {
    const refusal = refuseProtectedShopEmail(row.email, protectedEmails);
    if (refusal) return refusal;
  }
  return null;
}

export function planDirectoryImport(
  existingEmails: readonly string[],
  rows: readonly DirectoryPerson[],
  allowed: readonly string[],
  protectedEmails: readonly string[] = protectedShopEmails(),
): DirectoryPlan {
  const seen = new Map<string, DirectoryPerson>();
  let skipped = 0;
  for (const row of rows) {
    const email = row.email.trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 320) {
      skipped += 1;
      continue;
    }
    if (refuseProtectedShopEmail(email, protectedEmails)) {
      skipped += 1;
      continue;
    }
    const role = directoryRole(row.role, allowed);
    if (!role) {
      skipped += 1;
      continue;
    }
    if (seen.has(email)) skipped += 1;
    seen.set(email, {
      name: personName(row.name, email),
      email,
      role,
      windowsLogin: clean(row.windowsLogin, 32),
      licenseSeat: clean(row.licenseSeat, 80),
    });
  }
  const existing = new Set(existingEmails.map((email) => email.trim().toLowerCase()).filter(Boolean));
  const add: DirectoryPerson[] = [];
  const update: DirectoryPerson[] = [];
  for (const person of seen.values()) {
    if (existing.has(person.email)) update.push(person);
    else add.push(person);
  }
  return { add, update, skipped };
}

const LEVELS = new Set(["none", "view", "edit", "admin"]);

function readDefaults(raw: unknown): Record<string, string> {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "string" && LEVELS.has(value)) out[key] = value;
  }
  return out;
}

async function writeSeat(q: RowQuery, shopId: string, person: DirectoryPerson): Promise<void> {
  await q(
    `insert into windows_seat (shop_id, email, windows_login, license_seat, updated_at)
     values ($1, $2, $3, $4, now())
     on conflict (shop_id, email) do update set
       windows_login = excluded.windows_login,
       license_seat = excluded.license_seat,
       updated_at = now()`,
    [shopId, person.email, person.windowsLogin, person.licenseSeat],
  );
}

/**
 * Add new people and refresh the Windows seat for people already on this shop.
 * Existing roles are left as they are. The file is not stored.
 */
export async function applyDirectoryPlan(
  q: RowQuery,
  shopId: string,
  plan: DirectoryPlan,
  modules: readonly { id: string }[],
  protectedEmails: readonly string[] = protectedShopEmails(),
): Promise<{ added: number; updated: number }> {
  let added = 0;
  let updated = 0;
  const blocked = (email: string) => refuseProtectedShopEmail(email, protectedEmails) !== null;
  for (const person of plan.update) {
    if (person.role === "owner" || person.role === "developer" || blocked(person.email)) continue;
    await writeSeat(q, shopId, person);
    updated += 1;
  }
  for (const person of plan.add) {
    if (person.role === "owner" || person.role === "developer" || blocked(person.email)) continue;
    const inserted = await q<{ id: number }>(
      `insert into employees (shop_id, name, email, role, active)
       values ($1, $2, $3, $4, true)
       returning id`,
      [shopId, person.name, person.email, person.role],
    );
    const id = Number(inserted[0]?.id);
    if (!id) continue;
    const defaults = await q<{ defaults: unknown }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, person.role],
    );
    const access = readDefaults(defaults[0]?.defaults);
    for (const mod of modules) {
      const level = access[mod.id];
      await q(`insert into employee_access (employee_id, module_id, access) values ($1, $2, $3)`, [
        id,
        mod.id,
        level && LEVELS.has(level) ? level : "none",
      ]);
    }
    await writeSeat(q, shopId, person);
    added += 1;
  }
  return { added, updated };
}
