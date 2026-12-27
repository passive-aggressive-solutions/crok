/**
 * Pure layout helpers for the printed proposal. Kept free of React so the
 * page-break rules can be unit tested.
 */

/** Rows kept glued to a group heading so a heading never sits alone at a page bottom. */
export const GROUP_HEAD_ROWS = 3;

export type GroupChunks<T> = { head: T[]; rest: T[] };

/** Split a group's rows into the unbreakable head (heading + first rows) and the rest. */
export function splitGroupRows<T>(rows: T[], keep = GROUP_HEAD_ROWS): GroupChunks<T> {
  const n = Math.max(1, Math.floor(keep));
  // Never leave a single orphan row behind on its own.
  const cut = rows.length <= n + 1 ? rows.length : n;
  return { head: rows.slice(0, cut), rest: rows.slice(cut) };
}

/** Label for the revision shown in the page footer. */
export function revisionLabel(latestPublished: number | null | undefined): string {
  if (!latestPublished || latestPublished < 1) return "Original";
  return `Rev ${latestPublished}`;
}

/** Value beside the Rev label. The word Rev is the label, so it is not repeated here. */
export function revisionMark(latestPublished: number | null | undefined): string {
  if (!latestPublished || latestPublished < 1) return "Original";
  return String(Math.floor(latestPublished));
}

/** Text for the @page footer: escapes characters that would break a CSS string. */
export function cssString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ")}"`;
}

export const FALLBACK_COMPANY = "CROK";

/** Name printed on the proposal: CROKPIT company name, else shop id, else CROK. */
export function proposalCompanyName(rec: { name?: string | null; shopId?: string | null } | null | undefined): string {
  const name = rec?.name?.trim();
  if (name) return name;
  const shop = rec?.shopId?.trim();
  if (shop) return shop;
  return FALLBACK_COMPANY;
}

/**
 * Issuing company on the contract form. The same name the proposal header prints.
 * Blank when nothing is stored, so the form can keep its own empty message
 * instead of the proposal's product fallback.
 */
export function contractFormCompanyName(rec: { name?: string | null; shopId?: string | null } | null | undefined): string {
  const name = rec?.name?.trim() ?? "";
  const shopId = rec?.shopId?.trim() ?? "";
  if (!name && !shopId) return "";
  return proposalCompanyName({ name, shopId });
}

/** Columns that would hold a project or site address, if a shop has stored one. */
export const SITE_ADDRESS_COLUMNS = ["site_address", "job_address"] as const;

/** The first known site-address column present on a table, or null. */
export function siteAddressColumn(columns: readonly string[]): (typeof SITE_ADDRESS_COLUMNS)[number] | null {
  const have = new Set(columns.map((c) => c.toLowerCase()));
  return SITE_ADDRESS_COLUMNS.find((c) => have.has(c)) ?? null;
}

/** Stored address text, one line per row already in the value. Blank rows drop out. */
export function addressLines(value: string | null | undefined): string[] {
  return String(value ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export type LetterheadContact = {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
  phone?: string | null;
  web?: string | null;
};

function contactPiece(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

/**
 * Lines under the company name. Empty fields are skipped. City, region, and
 * postal code share a line separated by spaces — nothing else is inserted.
 */
export function letterheadContactLines(contact: LetterheadContact | null | undefined): string[] {
  if (!contact) return [];
  const cityLine = [contactPiece(contact.city), contactPiece(contact.region), contactPiece(contact.postalCode)]
    .filter(Boolean)
    .join(" ");
  return [
    contactPiece(contact.address1),
    contactPiece(contact.address2),
    cityLine,
    contactPiece(contact.country),
    contactPiece(contact.phone),
    contactPiece(contact.web),
  ].filter(Boolean);
}

/**
 * What the letterhead prints for the company. The stored name is the wordmark
 * when there is no logo. When a logo is present the mark carries the name, so
 * the header prints the contact lines under the mark and does not repeat it.
 * `name` is still the stored text, for the signature and the running footer.
 * Surrounding whitespace is not part of the name; punctuation inside it stays.
 */
/** How many offices fit beside the proposal box without growing the header. */
export const PROPOSAL_HEADER_OFFICE_CAP = 5;

export type ProposalOfficePick = {
  id: number;
  name: string;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
  phone?: string | null;
  showOnEstimate: boolean;
  active?: boolean;
  sortOrder?: number;
  /**
   * Shop main office (`office_locations.is_main`). At most one row is true.
   * Absent or false on every row means the shop has not flagged a main office.
   */
  isMain?: boolean;
};

export type ProposalHeaderOffice = {
  id: number;
  name: string;
  lines: string[];
};

function officePiece(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

/** Compact address and phone under an office name. Blank pieces drop out. */
export function proposalOfficeLines(office: Pick<
  ProposalOfficePick,
  "address1" | "address2" | "city" | "region" | "postalCode" | "phone"
>): string[] {
  const street = officePiece(office.address1) || officePiece(office.address2);
  const city = [officePiece(office.city), officePiece(office.region), officePiece(office.postalCode)]
    .filter(Boolean)
    .join(" ");
  return [street, city, officePiece(office.phone)].filter(Boolean);
}

function officeSort(a: ProposalOfficePick, b: ProposalOfficePick): number {
  return (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || a.id - b.id;
}

/**
 * The office that leads the proposal header.
 *
 * The shop's main office (`isMain`, from `office_locations.is_main`) leads.
 * The company record stores a name and a shop id, not a street address, so
 * there is no separate company-address setting to consult. When no row is
 * flagged, the first active office in sort order leads. That is the same
 * choice migration 0103 makes when a shop has offices but none is main.
 * An archived office leads only when every office is archived.
 */
export function proposalHeaderLead(offices: readonly ProposalOfficePick[]): ProposalOfficePick | undefined {
  const flagged = offices.filter((office) => office.isMain);
  const activeFlagged = flagged.find((office) => office.active !== false);
  if (activeFlagged) return activeFlagged;
  if (flagged.length > 0) return flagged[0];
  const active = offices.filter((office) => office.active !== false);
  const pool = active.length > 0 ? active : offices;
  return [...pool].sort(officeSort)[0];
}

function toHeaderOffice(office: ProposalOfficePick): ProposalHeaderOffice {
  return {
    id: office.id,
    name: officePiece(office.name) || "Office",
    lines: proposalOfficeLines(office),
  };
}

/**
 * Header offices: the main office first, then the proposal's office (when it
 * is a different office), then offices checked Show on estimate, in their
 * existing order, at most five. The main office is included even when Show
 * on estimate is off, because the address under the logo no longer repeats it.
 * A proposal office that would have been the only block stays out of the list;
 * the main office is that block. Archived offices are skipped unless they are
 * the proposal's office or the main office.
 */
export function proposalHeaderOffices(
  offices: readonly ProposalOfficePick[],
  generatingOfficeId: number | null | undefined,
): ProposalHeaderOffice[] {
  const byId = new Map<number, ProposalOfficePick>();
  for (const office of offices) {
    const id = Number(office.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!byId.has(id)) byId.set(id, office);
  }
  const list = [...byId.values()];
  const lead = proposalHeaderLead(list);
  if (!lead) return [];
  const generating = generatingOfficeId != null ? byId.get(Number(generatingOfficeId)) : undefined;
  const checked = list
    .filter((office) => office.showOnEstimate && office.active !== false && office.id !== generating?.id)
    .sort(officeSort);
  const picked: ProposalOfficePick[] = [];
  if (generating) picked.push(generating);
  for (const office of checked) {
    if (picked.length >= PROPOSAL_HEADER_OFFICE_CAP) break;
    picked.push(office);
  }
  // One proposal office and nothing checked used to be hidden so the address
  // under the logo could stand for the company. That address is not printed
  // once an office block is on the header, so the main office is the block.
  const onlyProposal = Boolean(generating && picked.length === 1);
  const others = (onlyProposal ? [] : picked).filter((office) => office.id !== lead.id);
  return [lead, ...others].slice(0, PROPOSAL_HEADER_OFFICE_CAP).map(toHeaderOffice);
}

export function letterheadIdentity(input: {
  companyName: string;
  hasLogo: boolean;
  contactLines?: string[] | null;
}): { wordmark: string | null; name: string | null; lines: string[] } {
  const shown = String(input.companyName ?? "").trim();
  const lines = (input.contactLines ?? []).map((line) => String(line).trim()).filter(Boolean);
  if (input.hasLogo) return { wordmark: null, name: shown || null, lines };
  return { wordmark: shown || null, name: null, lines };
}

export type PreparedForFields = {
  company?: string | null;
  contactName?: string | null;
  title?: string | null;
  address?: readonly string[] | null;
  phone?: string | null;
  email?: string | null;
  /** Free-text client on the estimate, used when no customer record matched. */
  fallback?: string | null;
};

function piece(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

/**
 * Prepared-for lines, in order: contact, company, title, address, phone, email.
 * Blank fields are left out, so a missing phone does not leave an empty label.
 */
export function preparedForRows(input: PreparedForFields): string[] {
  const contact = piece(input.contactName);
  const company = piece(input.company);
  const title = piece(input.title);
  const address = (input.address ?? []).map((line) => piece(line)).filter(Boolean);
  const phone = piece(input.phone);
  const email = piece(input.email);
  const fallback = piece(input.fallback);
  const rows: string[] = [];
  if (contact) rows.push(contact);
  if (company && company.toLowerCase() !== contact.toLowerCase()) rows.push(company);
  if (!contact && !company) rows.push(fallback || "—");
  if (title) rows.push(title);
  rows.push(...address);
  if (phone) rows.push(phone);
  if (email) rows.push(email);
  return rows;
}

/**
 * How far to drop the signature block when this sheet has empty room under it.
 * A later block that stays on the sheet (terms, for example) keeps that room.
 * The gap above the accreditation strip stays, and a full sheet is left alone.
 */
export const SIGNATURE_KEEP_ABOVE_PX = 12;

/**
 * Scale of a sheet that has a CSS transform. 1 when it is not scaled.
 * Subpixel noise stays 1 so a desktop preview seats the signature on the
 * same pixels. A phone scale is well below this.
 */
export function previewLayoutScale(visualWidth: number, layoutWidth: number): number {
  if (!(visualWidth > 0) || !(layoutWidth > 0)) return 1;
  const scale = visualWidth / layoutWidth;
  if (!Number.isFinite(scale) || !(scale > 0)) return 1;
  if (Math.abs(scale - 1) <= 0.002) return 1;
  return scale;
}

/** A getBoundingClientRect delta, back in layout pixels, so print keeps the unscaled seat. */
export function unscaledPreviewPx(visualPx: number, scale: number): number {
  if (!Number.isFinite(visualPx)) return visualPx;
  if (!Number.isFinite(scale) || !(scale > 0) || scale === 1) return visualPx;
  return visualPx / scale;
}

export function signatureDropPx(input: {
  pageH: number;
  signTop: number;
  signBottom: number;
  /** Bottom of the content that belongs on this sheet, same coordinates as the signature. */
  sliceBottom: number;
}): number {
  const { pageH, signTop, signBottom, sliceBottom } = input;
  if (!(pageH > 0) || !Number.isFinite(signTop) || !Number.isFinite(signBottom)) return 0;
  if (signBottom <= 1 || signTop >= pageH - 1) return 0;
  if (signBottom < sliceBottom - 32) return 0;
  const push = Math.floor(pageH - signBottom - SIGNATURE_KEEP_ABOVE_PX);
  if (push < 16) return 0;
  return push;
}

/** Up to three initials from a company name. */
export function companyInitials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s&-]/gu, " ")
    .split(/[\s-]+/)
    .filter((w) => w && w !== "&" && !/^(the|of|and|inc|llc|co|ltd|corp)$/i.test(w));
  if (words.length === 0) return name.trim().slice(0, 2).toUpperCase() || "C";
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 3).map((w) => w[0]).join("").toUpperCase();
}
