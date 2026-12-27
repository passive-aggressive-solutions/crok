/**
 * Outlook contacts and the existing mailing-list paste.
 * Home, other, and untyped addresses are dropped here, before a row is
 * staged, previewed, or logged. The result has no field that can hold them.
 */
import { parseOutlookPeople } from "./outlook-people.ts";
import { normalizeEmail } from "./shop.ts";

export type WorkContact = {
  name: string;
  email: string;
  phone: string;
  title: string;
  department: string;
  company: string;
  street: string;
  city: string;
  state: string;
  postal: string;
  country: string;
};

export type OutlookSource = "outlook_csv" | "vcard" | "paste";

export type OutlookParse = {
  source: OutlookSource;
  people: WorkContact[];
};

const EMPTY: WorkContact = {
  name: "",
  email: "",
  phone: "",
  title: "",
  department: "",
  company: "",
  street: "",
  city: "",
  state: "",
  postal: "",
  country: "",
};

type BagKey = "given" | "middle" | "family" | "display" | "email" | "email2" | "phone" | "phone2" | "mobile" | "title" | "honor" | "department" | "company" | "street" | "city" | "state" | "postal" | "country";

const KEEP: Record<string, BagKey> = {
  "first name": "given",
  "given name": "given",
  "last name": "family",
  surname: "family",
  "middle name": "middle",
  "display name": "display",
  "full name": "display",
  name: "display",
  "e mail address": "email",
  "email address": "email",
  "e mail": "email",
  email: "email",
  "primary email": "email",
  "e mail 2 address": "email2",
  "email 2 address": "email2",
  "business phone": "phone",
  "business phone 2": "phone2",
  "work phone": "phone",
  "company main phone": "phone",
  "mobile phone": "mobile",
  "business mobile": "mobile",
  mobile: "mobile",
  "cell phone": "mobile",
  "job title": "title",
  department: "department",
  company: "company",
  "company name": "company",
  "business street": "street",
  "business address street": "street",
  "business address": "street",
  "work street": "street",
  "work address": "street",
  "business city": "city",
  "business address city": "city",
  "work city": "city",
  "business state": "state",
  "business address state": "state",
  "work state": "state",
  "business postal code": "postal",
  "business zip": "postal",
  "business address postal code": "postal",
  "work postal code": "postal",
  "business country": "country",
  "business country region": "country",
  "business address country": "country",
  "work country": "country",
  title: "honor",
};

const HONOR = /^(mr|mrs|ms|miss|dr|mx)\.?$/i;

function clip(value: unknown, max: number): string {
  const raw = String(value ?? "");
  let text = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    text += code < 32 ? " " : raw[i];
  }
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Copy the work fields and nothing else. Extra keys are dropped. */
export function workContactOnly(input: Partial<WorkContact>): WorkContact {
  return {
    name: clip(input.name, 200),
    email: normalizeEmail(clip(input.email, 320)).slice(0, 320),
    phone: clip(input.phone, 80),
    title: clip(input.title, 120),
    department: clip(input.department, 120),
    company: clip(input.company, 160),
    street: clip(input.street, 200),
    city: clip(input.city, 80),
    state: clip(input.state, 40),
    postal: clip(input.postal, 20),
    country: clip(input.country, 80),
  };
}

export function workLine(contact: Pick<WorkContact, "street" | "city" | "state" | "postal" | "country">): string {
  return [contact.street, contact.city, contact.state, contact.postal, contact.country].map((part) => part.trim()).filter(Boolean).join(", ");
}

function normHeader(name: string): string {
  return name.trim().toLowerCase().replace(/[_/]+/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Home, other, personal, and private columns are not read. */
export function isPersonalHeader(name: string): boolean {
  const n = normHeader(name);
  if (!n) return false;
  return /\bhome\b/.test(n) || /\bother\b/.test(n) || /\bpersonal\b/.test(n) || /\bprivate\b/.test(n);
}

function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") {
      row.push(cur);
      cur = "";
    } else if (ch === "\n") {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = "";
    } else cur += ch;
  }
  if (cur.length || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0));
}

function looksLikeCsv(rows: string[][]): boolean {
  const head = rows[0];
  if (!head || head.length < 2) return false;
  return head.some((cell) => {
    const key = normHeader(cell);
    return isPersonalHeader(cell) || Boolean(KEEP[key]);
  });
}

function joinPhone(parts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const value = clip(part, 40);
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out.join(", ").slice(0, 80);
}

function fromBag(bag: Partial<Record<BagKey, string>>): WorkContact {
  const email = normalizeEmail(clip(bag.email || bag.email2 || "", 320));
  const given = [bag.given, bag.middle, bag.family].map((part) => clip(part, 80)).filter(Boolean).join(" ");
  let name = clip(bag.display || given, 200);
  if (!name && email.includes("@")) {
    name = clip(email.split("@")[0]?.replace(/[._+]+/g, " "), 200);
  }
  let title = clip(bag.title, 120);
  const honor = clip(bag.honor, 40);
  if (!title && honor && !HONOR.test(honor)) title = clip(honor, 120);
  return workContactOnly({
    name,
    email,
    phone: joinPhone([bag.phone || "", bag.phone2 || "", bag.mobile || ""]),
    title,
    department: bag.department,
    company: bag.company,
    street: bag.street,
    city: bag.city,
    state: bag.state,
    postal: bag.postal,
    country: bag.country,
  });
}

function fromCsv(text: string): WorkContact[] {
  const rows = parseCsv(text);
  if (!looksLikeCsv(rows)) return [];
  const headers = rows[0]!.map((cell) => {
    if (isPersonalHeader(cell)) return "drop" as const;
    return KEEP[normHeader(cell)] ?? ("" as const);
  });
  const people: WorkContact[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i]!;
    const bag: Partial<Record<BagKey, string>> = {};
    headers.forEach((key, index) => {
      if (!key || key === "drop") return;
      const value = cells[index] ?? "";
      if (!bag[key]) bag[key] = value;
    });
    const person = fromBag(bag);
    if (!person.name && !person.email) continue;
    people.push(person);
  }
  return people;
}

function unfold(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "");
}

function unescapePart(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "\\" && i + 1 < value.length) {
      const next = value[i + 1]!;
      out += next === "n" || next === "N" ? " " : next;
      i += 1;
    } else out += value[i];
  }
  return out.trim();
}

function splitSemi(value: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "\\" && i + 1 < value.length) {
      cur += value[i]! + value[i + 1]!;
      i += 1;
    } else if (value[i] === ";") {
      out.push(unescapePart(cur));
      cur = "";
    } else cur += value[i];
  }
  out.push(unescapePart(cur));
  return out;
}

function paramTypes(params: string): string[] {
  const out: string[] = [];
  for (const raw of params.split(";")) {
    const part = raw.trim();
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq < 0) {
      out.push(part.replace(/"/g, "").toLowerCase());
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).replace(/"/g, "");
    if (key === "type") {
      for (const type of val.split(",")) {
        const token = type.trim().toLowerCase();
        if (token) out.push(token);
      }
    }
  }
  return out;
}

function propName(name: string): string {
  const bare = name.trim().toLowerCase();
  const dot = bare.lastIndexOf(".");
  return dot >= 0 ? bare.slice(dot + 1) : bare;
}

function personalType(types: string[]): boolean {
  return types.some((type) => type === "home" || type === "other" || type === "personal" || type === "private");
}

function workType(types: string[]): boolean {
  return types.some((type) => type === "work" || type === "office" || type === "business");
}

type Card = Partial<WorkContact> & { mobile: string; given: string; family: string };

function blankCard(): Card {
  return { ...EMPTY, mobile: "", given: "", family: "" };
}

function fromCards(text: string): WorkContact[] {
  const src = unfold(text);
  if (!/BEGIN:VCARD/i.test(src)) return [];
  const blocks = src.split(/BEGIN:VCARD/i).slice(1);
  const people: WorkContact[] = [];
  for (const block of blocks) {
    const body = block.split(/END:VCARD/i)[0] ?? "";
    const card = blankCard();
    for (const line of body.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const colon = trimmed.indexOf(":");
      if (colon <= 0) continue;
      const head = trimmed.slice(0, colon);
      const value = trimmed.slice(colon + 1).trim();
      const semi = head.indexOf(";");
      const name = propName(semi < 0 ? head : head.slice(0, semi));
      const types = paramTypes(semi < 0 ? "" : head.slice(semi + 1));
      if (name === "fn" && !card.name) card.name = clip(unescapePart(value), 200);
      else if (name === "n") {
        const parts = splitSemi(value);
        card.family = clip(parts[0], 80);
        card.given = clip(parts[1], 80);
      } else if (name === "email") {
        const email = normalizeEmail(clip(unescapePart(value), 320));
        if (email.includes("@") && !card.email) card.email = email;
      } else if (name === "title" && !card.title) card.title = clip(unescapePart(value), 120);
      else if (name === "org") {
        const parts = splitSemi(value);
        if (!card.company) card.company = clip(parts[0], 160);
        if (!card.department && parts[1]) card.department = clip(parts[1], 120);
      } else if (name === "tel") {
        if (personalType(types) || types.includes("fax") || types.includes("pager")) continue;
        const number = clip(unescapePart(value), 40);
        if (!number) continue;
        const mobile = types.some((type) => type === "cell" || type === "mobile" || type === "pcs");
        if (mobile) card.mobile = card.mobile || number;
        else if (!card.phone) card.phone = number;
      } else if (name === "adr") {
        if (personalType(types) || !workType(types)) continue;
        const parts = splitSemi(value);
        card.street = clip(parts[2], 200);
        card.city = clip(parts[3], 80);
        card.state = clip(parts[4], 40);
        card.postal = clip(parts[5], 20);
        card.country = clip(parts[6], 80);
      }
    }
    const named = clip(card.name || `${card.given} ${card.family}`, 200);
    const person = workContactOnly({
      ...card,
      name: named,
      phone: joinPhone([card.phone || "", card.mobile || ""]),
    });
    if (!person.name && !person.email) continue;
    people.push(person);
  }
  return people;
}

function fromPaste(text: string): WorkContact[] {
  return parseOutlookPeople({ text }).map((person) => workContactOnly({ name: person.name, email: person.email }));
}

export function parseOutlookContacts(text: string): OutlookParse {
  const raw = String(text ?? "");
  if (/BEGIN:VCARD/i.test(raw)) return { source: "vcard", people: fromCards(raw) };
  const rows = parseCsv(raw);
  if (looksLikeCsv(rows)) return { source: "outlook_csv", people: fromCsv(raw) };
  return { source: "paste", people: fromPaste(raw) };
}

/** A stored filename is an extension label, never the name the person picked. */
export function outlookStoredFilename(source: OutlookSource): string {
  if (source === "vcard") return "contacts.vcf";
  if (source === "outlook_csv") return "contacts.csv";
  return "paste.txt";
}
