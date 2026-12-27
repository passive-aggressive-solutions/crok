/**
 * Receipt rules shared by the expense queue (/api/edgekit-queue) and its tests.
 * Pure functions only: no database, no aliases, so node --test can import it.
 *
 * Modalix routing modes (env MODALIX_RECEIPTS), kept so an old value still parses:
 *   off    - Modalix gets nothing; the 4090 claims every queued receipt.
 *   shadow - The 4090 flow is unchanged. A Modalix peek would be stored beside
 *            the row (documents.modalix_read) without touching status or facts.
 *   live   - A Modalix claim would go first.
 * The server does not use these to serve receipts. modalixServesReceipts is
 * always false: receipt photos are read on the 4090.
 */

export const MODALIX_MODES = ["off", "shadow", "live"] as const;
export type ModalixMode = (typeof MODALIX_MODES)[number];

/** The 4090 takes a queued receipt after this long, in case the Modalix is down. */
export const MODALIX_FALLBACK_SECONDS = 180;
/** Times the Modalix may claim (live) or try (shadow) one receipt. */
export const MODALIX_MAX_TRIES = 2;
/** 4090 read errors before the receipt stops going back to the queue. */
export const MAX_READ_ERRORS = 3;
/** Shadow mode only looks back this far for receipts to read. */
export const SHADOW_LOOKBACK_DAYS = 3;

export function modalixReceiptMode(raw: string | undefined | null): ModalixMode {
  const v = String(raw ?? "")
    .trim()
    .toLowerCase();
  return (MODALIX_MODES as readonly string[]).includes(v) ? (v as ModalixMode) : "shadow";
}

/**
 * Receipt photos are read on the local 4090. The env value is not consulted.
 */
export function modalixServesReceipts(): boolean {
  return false;
}

const MONEY = /([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})/;
const MONEY_G = new RegExp(MONEY.source, "g");
const SUBTOTAL = /\bsub\s*-?\s*total\b/i;
const DUE =
  /\b(total\s*sales|grand\s*total|amount\s*due|balance\s*due|total\s*due|sub\s*total|total|amount)\b/i;
const ASIDE = /sav(?:e|ed|ing|ings)|markdown|discount|coupon|\bchange\b|\btax\b/i;
/**
 * The amount paid. The label is exactly one of these, then optional ':' and a
 * currency symbol, then the amount. TOTAL CASH / TOTAL QTY / TOTAL PAID do not match.
 */
const PAYABLE_TOTAL_LINE = new RegExp(
  `^\\s*(grand\\s+total|amount\\s+due|balance\\s+due|total\\s+due|total)\\s*:?\\s*[$€£]?\\s*(${MONEY.source})\\b`,
  "i",
);

export function evidenceSupports(amount: number, evidence: string): boolean {
  if (!(amount > 0) || !evidence.trim()) return false;
  const compact = evidence.replace(/[^0-9.]/g, "");
  const needle = String(amount);
  const cents = amount.toFixed(2);
  return (
    evidence.includes(needle) ||
    evidence.includes(cents) ||
    compact.includes(needle) ||
    compact.includes(cents)
  );
}

/** A printed TOTAL / TOTAL DUE / GRAND TOTAL / AMOUNT DUE / BALANCE DUE with a dollar figure. */
export function hasGrandTotal(raw: string): boolean {
  for (const line of String(raw ?? "").split(/\n/)) {
    if (isPayableTotalLine(line)) return true;
  }
  return false;
}

/** TOTAL / TOTAL DUE / GRAND TOTAL / AMOUNT DUE / BALANCE DUE, optional ':' or currency symbol, then the amount. */
function payableTotalAmount(line: string): number | null {
  const match = String(line ?? "").match(PAYABLE_TOTAL_LINE);
  if (!match) return null;
  const n = Number(match[2].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function isPayableTotalLine(line: string): boolean {
  const n = payableTotalAmount(line);
  return n !== null && n >= 0;
}

/** A line that says total (or tax, change, tendered, savings) but is not an allowed label. */
function sideTotalLine(line: string): boolean {
  if (isPayableTotalLine(line)) return false;
  if (SUBTOTAL.test(line)) return true;
  if (/\b(?:grand\s*total|amount\s*due|balance\s*due|total)\b/i.test(line)) return true;
  if (ASIDE.test(line) || /\btender(?:ed)?\b/i.test(line)) return true;
  return false;
}

/** OCR with those side lines removed, so their amounts cannot confirm a total. */
function payableLines(raw: string): string {
  return String(raw ?? "")
    .split(/\n/)
    .filter((line) => !sideTotalLine(line))
    .join("\n");
}

/**
 * Card masks (XXXX1234), rule lines (----, ====, box drawing) and dotted leaders.
 * Stripped before the repeat test so a normal slip is not treated as a stuck model.
 */
const MASK_RUN = /[-_=.\~*#Xx\u2500-\u257F\u2580-\u259F]{2,}/g;

/** Eight or more of the same letter or digit, after masks and rules are gone. */
function repeatedLoop(raw: string): boolean {
  return /([A-Za-z0-9])\1{7,}/.test(raw.replace(MASK_RUN, ""));
}

/**
 * The transcript is the copy instruction and nothing else.
 * A real line that merely contains "printed line" or "do not invent" is not an echo.
 */
function promptEcho(raw: string): boolean {
  const compact = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (
    !/copy every printed line|do not invent a number|do not repeat|merchant line|keep the words and the amount on the same line|no introduction/i.test(
      compact,
    )
  )
    return false;
  const left = compact
    .replace(
      /copy every printed line, starting with the shop name, the date, the subtotal, the tax, the total, and how it was paid\.?/gi,
      " ",
    )
    .replace(/starting with the shop name, the date, the subtotal, the tax, the total, and how it was paid\.?/gi, " ")
    .replace(/then copy the remaining lines\.?/gi, " ")
    .replace(/copy every printed line\.?/gi, " ")
    .replace(/keep the words and the amount on the same line\.?/gi, " ")
    .replace(/no introduction\.?/gi, " ")
    .replace(/do not invent a number\.?/gi, " ")
    .replace(/do not repeat\b[^.]{0,40}\.?/gi, " ")
    .replace(/merchant line\.?/gi, " ")
    .replace(/[^A-Za-z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (/\d+\.\d{2}/.test(left) || left.length >= 12) return false;
  return true;
}

/**
 * Dollar amount on a line whose label is exactly TOTAL, TOTAL DUE, GRAND TOTAL, AMOUNT DUE, or BALANCE DUE.
 * A colon or currency symbol may sit between the label and the amount. Nothing else may.
 */
function labeledPayableAmounts(raw: string): number[] {
  const out: number[] = [];
  for (const line of String(raw ?? "").split(/\n/)) {
    const n = payableTotalAmount(line);
    if (n !== null && n >= 0) out.push(n);
  }
  return out;
}

function matchesLabeledTotal(amount: number, raw: string): boolean {
  const labeled = labeledPayableAmounts(raw);
  if (labeled.length === 0) return true;
  return labeled.some((n) => Math.abs(n - amount) < 0.001);
}

/**
 * The quoted line, or its amount, has to be in the OCR text. A model quote alone is not a total.
 * When the slip prints a TOTAL, AMOUNT DUE, or BALANCE DUE, that figure is the only total.
 * A price that appears only on an item line does not confirm a different amount.
 */
function appearsInOcr(quoted: string, amount: number, raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  if (labeledPayableAmounts(text).length > 0) return matchesLabeledTotal(amount, text);
  if (/\b(?:grand\s*total|amount\s*due|balance\s*due|total)\b/i.test(quoted) && payableTotalAmount(quoted) === null)
    return false;
  const line = quoted.replace(/\s+/g, " ").trim().toLowerCase();
  const hay = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (line && hay.includes(line)) return true;
  return evidenceSupports(amount, payableLines(text));
}

/** The amount the customer paid. A masked card number is not a model loop. */
export function payableEvidence(amount: number, evidence: string, raw = ""): boolean {
  if (repeatedLoop(raw) || promptEcho(raw)) return false;
  // The printed TOTAL / TOTAL DUE / GRAND TOTAL / AMOUNT DUE / BALANCE DUE wins over an item price.
  if (!matchesLabeledTotal(amount, raw)) return false;
  const quoted = evidence.trim();
  const body = quoted.replace(/^\s*(STORE|TOTAL|PAID|SAVINGS|LAST|FOOT)\s*:\s*/i, "").trim();
  const exact = payableTotalAmount(quoted) ?? payableTotalAmount(body);
  // TOTAL CASH, TOTAL QTY, TOTAL TENDERED, and any other extra word are not the label.
  if (
    exact === null &&
    /\b(?:grand\s*total|amount\s*due|balance\s*due|total)\b/i.test(quoted) &&
    !SUBTOTAL.test(quoted)
  ) {
    return false;
  }
  if (exact !== null) {
    if (Math.abs(exact - amount) >= 0.001 || !evidenceSupports(amount, quoted)) return false;
    return appearsInOcr(quoted, amount, raw);
  }
  // A SUBTOTAL is never the amount paid when the slip also prints a TOTAL.
  if (SUBTOTAL.test(body) && hasGrandTotal(raw)) return false;
  if (ASIDE.test(body)) {
    const before = body.split(ASIDE)[0] ?? "";
    if (!(DUE.test(before) && evidenceSupports(amount, before))) return false;
    return appearsInOcr(before, amount, raw);
  }
  if (DUE.test(body) && evidenceSupports(amount, body)) return appearsInOcr(body, amount, raw);
  if (!evidenceSupports(amount, body)) return false;
  const figures = payableLines(raw).match(MONEY_G) || [];
  const nums = figures.map((hit) => Number(hit.replace(/,/g, ""))).filter((n) => n > 0);
  if (new Set(nums.map((n) => n.toFixed(2))).size < 3) return false;
  return Math.abs(Math.max(...nums) - amount) < 0.001;
}

const MONTH_NAME =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function monthNumber(name: string): number {
  return MONTH_INDEX[name.toLowerCase().slice(0, 3)] || 0;
}

function isoFromParts(y: number, m: number, d: number): string {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "Paid September 9, 2026", "Sept. 9, 2026", "9 September 2026". */
function namedDate(text: string): string {
  const monthFirst = text.match(
    new RegExp(`\\b(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s+(20\\d{2})\\b`, "i"),
  );
  if (monthFirst) return isoFromParts(Number(monthFirst[3]), monthNumber(monthFirst[1]), Number(monthFirst[2]));
  const dayFirst = text.match(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAME})\\.?\\s*,?\\s+(20\\d{2})\\b`, "i"),
  );
  if (dayFirst) return isoFromParts(Number(dayFirst[3]), monthNumber(dayFirst[2]), Number(dayFirst[1]));
  return "";
}

/** YYYY-MM-DD from "2026-10-02", "2026/10/02 14:18", "10/2/26", "Paid September 9, 2026". Empty when not a real date. */
export function toIsoDate(text: string): string {
  const s = String(text ?? "");
  let y = 0;
  let m = 0;
  let d = 0;
  // Two-digit day first: OCR often glues the time on ("2026-10-0214:18").
  const iso =
    s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{2})/) ||
    s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d)(?!\d)/);
  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else {
    const us = s.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/);
    if (!us) return namedDate(s);
    m = Number(us[1]);
    d = Number(us[2]);
    y = Number(us[3]);
    if (y < 100) y += 2000;
  }
  return isoFromParts(y, m, d);
}

const SLIP_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Calendar date for a suggestion. No clock and no zone label. */
export function formatSlipDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? "").trim());
  if (!match) return String(iso ?? "").trim();
  const month = SLIP_MONTHS[Number(match[2]) - 1];
  if (!month) return match[0];
  return `${month} ${Number(match[3])}, ${match[1]}`;
}

/** "Receipt from Grok xAI" -> "Grok xAI". A shop name that does not start that way is unchanged. */
export function stripReceiptVendor(raw: string): string {
  let s = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^\s*receipt\s+from\s*:\s+/i, "");
  s = s.replace(/^\s*receipt\s+from\s+/i, "");
  return s.trim().slice(0, 200);
}

/** Collapse spaces, split "4182BARDSTOWN", and read 0 as O inside words ("DEP0T"). */
export function cleanVendor(raw: string): string {
  let s = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/(?<=[A-Za-z])0(?=[A-Za-z])|(?<=[A-Za-z]{2})0\b|\b0(?=[A-Za-z]{2})/g, "O");
  s = s.replace(/(?<=\d)(?=[A-Za-z]{3})|(?<=[A-Za-z]{3})(?=\d)/g, " ");
  return s.replace(/\s+/g, " ").trim().slice(0, 200);
}

export function vendorLegible(vendor: string): boolean {
  const v = String(vendor ?? "").trim();
  if (v.length < 3 || !/[A-Za-z]{3,}/.test(v)) return false;
  const chars = v.replace(/\s/g, "");
  const letters = (chars.match(/[A-Za-z]/g) || []).length;
  if (letters < 0.6 * chars.length) return false;
  return !/sold\s*to|received|\btotal\b|\bsubtotal\b/i.test(v);
}

/**
 * Vendor candidate rules. Mirrors _VENDOR_NOISE / _PRICE / _QTY / _item_names in
 * scripts/crok-gpu-receipt.py (PR #26); the test cases in receipt-rules.test.ts match its self-test.
 * A candidate that looks like a line item, a price, a quantity line, header noise
 * ("sold to job 26-7164", "received Mike"), a total or a date is not a vendor.
 */
// Header/footer phrases that never occur in shop names: substrings, so OCR-glued or oddly spaced forms
// ("soldtojob26-7164", "sold tojob", "receivedDana", "REG#3", "CASHIER14") are caught. Same as _NOISE_PHRASE (#30).
const VENDOR_NOISE_PHRASE =
  /sold\s*to|^\s*(?:received|rec'?d\b)|cashier|\breg(?:ister)?\s*#?\s*\d|^\s*thank\s*(?:you|u)\b|^\s*please\s*come\s*again|item\s*count|download\s+(?:invoice|receipt)|receipt\s*number|invoice\s*number|payment\s*method/i;
// Whole-token header/footer words: a line is noise only when nothing else is left after removing these,
// numbers/ids, dates and times, so "Total Wine", "Rite Aid", "Cardinal Hardware", "Modern Supply" survive.
const VENDOR_NOISE_WORDS = new Set(
  `total subtotal sub amount network mode entry type tender card result chip item items count aid sequence seq
  author auth authorization approval approved code sold to job cashier reg register cash check change tax balance
  due paid payment visa mastercard amex discover debit credit contactless tap swipe ref trans transaction terminal
  term id no number date time of`.split(/\s+/).filter(Boolean),
);
const VENDOR_NOISE_LINE = /^(?:received|rec'?d)(?:\s+by)?\s+[A-Za-z.'-]+(?:\s+[A-Za-z.'-]+)?$|^thank\s*(?:you|u)\b|^please\s+come\s+again/i;
const VENDOR_DATE_TIME = new RegExp(
  `\\b\\d{4}-\\d{1,2}-\\d{1,2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b|\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?(?!\\w)|\\b(?:${MONTH_NAME})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\s*,?\\s+20\\d{2}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_NAME})\\.?\\s*,?\\s+20\\d{2}\\b`,
  "gi",
);

/** Header/footer/date line, never a vendor. Mirrors _noise_line in crok-gpu-receipt.py. */
export function vendorNoiseLine(s: string): boolean {
  if (VENDOR_NOISE_PHRASE.test(s) || VENDOR_NOISE_LINE.test(s)) return true;
  const rest = s.replace(VENDOR_DATE_TIME, " ");
  const words = rest.match(/[A-Za-z][A-Za-z'&.-]*|\S*\d\S*/g) || [];
  const left = words.filter(
    (w) => !/\d/.test(w) && !VENDOR_NOISE_WORDS.has(w.toLowerCase().replace(/^[.'-]+|[.'-]+$/g, "")),
  );
  return !left.some((w) => /[A-Za-z]{2}/.test(w));
}
const VENDOR_PRICE = /\$|\b\d+[.,]\d{2}\b/;
const VENDOR_QTY = /^\s*\d+(?:\.\d+)?\s*(?:x|@|ea\b|pcs?\b|qty\b)?\s+\S/i;

/** Descriptions of the priced item lines ("12 2x4 8ft $54.00" -> "2x4 8ft"). */
export function receiptItemNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of String(text ?? "").split(/\n/)) {
    const s = line.trim();
    if (!VENDOR_PRICE.test(s) || /total|tax|change|due/i.test(s)) continue;
    let d = s.replace(/^\s*\d+(?:\.\d+)?\s*(?:x|@)?\s+/, "");
    d = d.replace(/\$?\s*\d[\d,]*[.,]\d{2}/g, " ");
    d = d
      .replace(/\s+/g, " ")
      .replace(/\s+\d+\s*$/, "")
      .trim()
      .replace(/^[\s\-:@]+|[\s\-:@]+$/g, "")
      .toLowerCase();
    if (d) names.add(d);
  }
  return names;
}

/** Why a machine-read vendor cannot be used, or null when it can. `text` is the receipt transcript. */
export function vendorProblem(vendor: string | null | undefined, text = ""): string | null {
  const s = String(vendor ?? "").trim();
  if (!s) return "empty";
  if (!/[A-Za-z]{3}/.test(s)) return "no name";
  if (vendorNoiseLine(s)) return "header, total or date line";
  if (VENDOR_PRICE.test(s)) return "has a price";
  if (VENDOR_QTY.test(s)) return "quantity line";
  const low = s.replace(/\s+/g, " ").toLowerCase();
  for (const n of receiptItemNames(text)) {
    if (low === n || (low.length >= 4 && n.includes(low))) return "matches an item on the receipt";
  }
  return null;
}

export const VENDOR_REVIEW_REASON = "vendor unreadable";

/** Shown when the paid amount cannot be trusted. Other fields stay. */
export const TOTAL_REVIEW_REASON = "printed total needs a check";
export const TOTAL_REVIEW_SUMMARY = "The printed total needs a person to check.";

/**
 * The slip has no Total / Amount paid / Amount due line.
 * The amount is still filled in, and a person confirms it before accept.
 */
export const TOTAL_SUGGESTED_REASON = "suggested total, confirm it";

/** Shown when the subtotal was replaced with total minus tax. Total and tax stay. */
export const SUBTOTAL_DERIVED_REASON = "subtotal was derived";

/**
 * Shown when subtotal + tax or a card line does not match the total.
 * The total is left blank. The conflicting figures are in this text.
 */
export const TOTAL_CONFLICT_REASON = "totals do not match";

/** One cent. A printed tax line may round a penny away from subtotal + tax. */
export const RECEIPT_CENT_TOLERANCE = 1;

function cents(n: number): number {
  return Math.round(n * 100);
}

/** Subtotal + tax equals the total, to the cent. */
function moneyAdds(subtotal: number, tax: number, total: number): boolean {
  return cents(subtotal) + cents(tax) === cents(total);
}

/** Subtotal + tax is within one cent of the total. */
function sumClose(subtotal: number, tax: number, total: number): boolean {
  return Math.abs(cents(subtotal) + cents(tax) - cents(total)) <= RECEIPT_CENT_TOLERANCE;
}

function moneyClose(a: number, b: number): boolean {
  return Math.abs(cents(a) - cents(b)) <= RECEIPT_CENT_TOLERANCE;
}

/**
 * The tax figure is printed on its own tax line.
 * A total line that mentions tax does not count. 0.00 counts.
 * Same rule as `_tax_checked` in scripts/crok-gpu-receipt.py.
 */
export function taxEvidence(tax: number, raw: string): boolean {
  if (!Number.isFinite(tax) || tax < 0) return false;
  const centsText = tax.toFixed(2);
  for (const line of raw.split(/\n/)) {
    if (!/\btax\b/i.test(line)) continue;
    if (/\bsub\s*-?\s*total\b/i.test(line)) continue;
    if (/\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total)\b/i.test(line)) continue;
    if (tax === 0) return /\b0\.00\b/.test(line) || /\btax\b\s*[:-]?\s*0\b/i.test(line);
    if (evidenceSupports(tax, line) || line.includes(centsText)) return true;
  }
  return false;
}

const PAYMENT_LINE =
  /\b(debit|visa|mastercard|amex|discover|approved|approval|authori[sz]ation|authori[sz]ed)\b/i;
const NOT_PAYMENT_LINE =
  /\b(change|tender(?:ed)?|cash\s*back|sub\s*-?\s*total|\btax\b|sav(?:e|ed|ing|ings)|discount|coupon)\b/i;

function lineAmounts(line: string): number[] {
  return (String(line ?? "").match(MONEY_G) || [])
    .map((hit) => Number(hit.replace(/,/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function loneAmount(line: string): number | null {
  const match = String(line ?? "")
    .trim()
    .match(/^[$€£]?\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})$/);
  if (!match) return null;
  const n = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isPaymentCue(line: string): boolean {
  if (!line || isPayableTotalLine(line) || SUBTOTAL.test(line) || NOT_PAYMENT_LINE.test(line)) return false;
  return PAYMENT_LINE.test(line);
}

/**
 * Amounts on a card or approval line.
 * A lone figure just above "US Debit" or APPROVED counts. Change and tendered cash do not.
 */
export function paymentLineAmounts(raw: string): number[] {
  const lines = String(raw ?? "").split(/\n/);
  const found: number[] = [];
  const push = (n: number) => {
    if (n > 0 && !found.some((x) => cents(x) === cents(n))) found.push(n);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (isPayableTotalLine(line) || SUBTOTAL.test(line) || NOT_PAYMENT_LINE.test(line)) continue;
    if (isPaymentCue(line)) {
      const amounts = lineAmounts(line);
      if (amounts.length) push(amounts[amounts.length - 1]);
      continue;
    }
    const lone = loneAmount(line);
    if (lone === null) continue;
    const ahead = lines.slice(i + 1, i + 4);
    if (ahead.some((next) => isPaymentCue(next))) push(lone);
  }
  return found;
}

function amountFromSubtotal(evidence: string, raw: string): boolean {
  return SUBTOTAL.test(evidence) && !hasGrandTotal(raw);
}

/**
 * Why the printed total cannot be stored, or null when the figures agree.
 * Subtotal + tax must equal the total, to the cent, with one cent of slack.
 * A card or approval amount is checked the same way.
 * A missing subtotal is not a conflict. A subtotal used as the only total is not one either.
 */
export function receiptMoneyConflict(opts: {
  raw: string;
  amount: number;
  subtotal?: number;
  tax?: number;
  evidence?: string;
}): string | null {
  const amount = opts.amount;
  if (!(amount > 0)) return null;
  const raw = opts.raw || "";
  const evidence = opts.evidence || "";
  const parts: string[] = [];
  const subtotal = opts.subtotal;
  const tax = opts.tax;
  if (
    subtotal !== undefined &&
    tax !== undefined &&
    !amountFromSubtotal(evidence, raw) &&
    taxEvidence(tax, raw) &&
    !sumClose(subtotal, tax, amount)
  ) {
    const sum = (cents(subtotal) + cents(tax)) / 100;
    parts.push(`subtotal+tax ${sum.toFixed(2)}`);
  }
  const cards = paymentLineAmounts(raw);
  if (cards.some((n) => !moneyClose(n, amount))) {
    parts.push(`card ${cards.map((n) => n.toFixed(2)).join(", ")}`);
  }
  if (!parts.length) return null;
  return [`${TOTAL_CONFLICT_REASON}`, `total ${amount.toFixed(2)}`, ...parts].join("; ");
}

/** A stored read whose total was withheld because the figures disagreed. */
export function receiptTotalBlocked(
  facts: { needsReview?: boolean; reviewReason?: string } | null | undefined,
): boolean {
  if (!facts?.needsReview) return false;
  return String(facts.reviewReason || "").includes(TOTAL_CONFLICT_REASON);
}

/**
 * When the total and the tax already check out and the subtotal does not add up,
 * the subtotal becomes total minus tax. The total and the tax are not changed.
 * Same rule as `_apply_subtotal_guard` in scripts/crok-gpu-receipt.py.
 */
export function reconcileSubtotal(
  amount: number,
  subtotal: number | undefined,
  tax: number | undefined,
  raw: string,
  totalTrusted: boolean,
): { subtotal: number | undefined; derived: boolean } {
  if (!totalTrusted || tax === undefined || !(amount >= tax) || !taxEvidence(tax, raw)) {
    return { subtotal, derived: false };
  }
  if (subtotal !== undefined && moneyAdds(subtotal, tax, amount)) return { subtotal, derived: false };
  const next = (cents(amount) - cents(tax)) / 100;
  if (next < 0) return { subtotal, derived: false };
  if (subtotal !== undefined && cents(subtotal) === cents(next)) return { subtotal, derived: false };
  return { subtotal: next, derived: true };
}

export type ReceiptRead = {
  vendor?: unknown;
  amount?: unknown;
  date?: unknown;
  spentOn?: unknown;
  subtotal?: unknown;
  tax?: unknown;
  pay?: unknown;
  payLast4?: unknown;
  evidence?: unknown;
  needsReview?: unknown;
  reviewReason?: unknown;
};

export type TrustedReceiptFacts = {
  vendor: string;
  amount: number;
  spentOn: string;
  summary: string;
  subtotal?: number;
  tax?: number;
  pay?: string;
  /** Four digits from the card line, when the slip printed them. */
  payLast4?: string;
  /** True when the total was inferred (no Total / Amount paid / Amount due line). */
  suggested?: boolean;
  docKind: "receipt";
  needsReview?: boolean;
  reviewReason?: string;
};

export type ReceiptSlip = {
  vendor: string;
  amount: number;
  spentOn: string;
  pay: string;
  payLast4: string;
  /** "American Express ····5735", or "" when the slip does not say. */
  payLabel: string;
  confidence: "labeled" | "suggested" | "none";
  /** How many different unlabeled amounts were considered. 1 when the total is labeled. */
  amountCount: number;
  evidence: string;
};

function readMoney(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/** Optional money from a worker. 0 and "0.00" stay; a blank field is omitted. */
function optionalMoney(v: unknown): number | undefined {
  if (v === undefined || v === "") return undefined;
  const n = readMoney(v);
  if (n > 0 || v === 0 || v === "0" || v === "0.00") return n;
  return undefined;
}

function joinReasons(parts: Array<string | undefined>): string {
  const seen: string[] = [];
  for (const part of parts) {
    const reason = String(part ?? "").trim();
    if (reason && !seen.includes(reason)) seen.push(reason);
  }
  return seen.join("; ").slice(0, 120);
}

const FALLBACK_SKIP =
  /sav(?:e|ed|ing|ings)|markdown|discount|coupon|\bchange\b|\btax\b|\btender(?:ed)?\b|\bqty\b|\bitems?\b|\bcash\s*back\b|receipt\s*number|invoice\s*number|payment\s*method|\bdownload\b|\btotal\s+cash\b/i;
const BAD_TOTAL_LABEL = /\btotal\s+cash\b|\btender(?:ed)?\b|\bqty\b|\bitems?\b/i;

function lineMoney(line: string): number[] {
  return (String(line ?? "").match(MONEY_G) || [])
    .map((hit) => Number(hit.replace(/,/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 1_000_000);
}

/** Lower rank wins. Total / amount due beat amount paid, which beats a bare total, then subtotal. */
function labelRank(line: string): number | null {
  if (!lineMoney(line).length) return null;
  if (/sav(?:e|ed|ing|ings)|markdown|discount|coupon/i.test(line)) return null;
  if (/\btax\b/i.test(line) && !/\btotal\b/i.test(line)) return null;
  if (SUBTOTAL.test(line)) return 4;
  if (/total\s*sales|grand\s*total|amount\s*due|balance\s*due|total\s*due/i.test(line)) return 1;
  if (/amount\s*paid|amt\.?\s*paid|total\s*paid/i.test(line)) return 2;
  if (/\btotal\b/i.test(line) && !BAD_TOTAL_LABEL.test(line)) return 3;
  if (/\bamount\b/i.test(line) && !/\btender(?:ed)?\b/i.test(line)) return 5;
  return null;
}

function slipVendorName(text: string): string {
  for (const line of String(text ?? "").split(/\n/)) {
    const s = line.trim();
    if (!s || vendorProblem(s, text)) continue;
    const name = stripReceiptVendor(s);
    if (!name || vendorProblem(name, text)) continue;
    return name;
  }
  return "";
}

function payDetails(text: string): { pay: string; payLabel: string; payLast4: string } {
  const low = text.toLowerCase();
  let pay = "";
  let name = "";
  if (/(?<![a-z])debit/.test(low)) {
    pay = "debit";
    name = "Debit";
  } else if (/(?<![a-z])cash(?![a-z])/.test(low)) {
    pay = "cash";
    name = "Cash";
  } else if (/(?<![a-z])(?:che(?:ck|que)|chk)(?![a-z])/.test(low)) {
    pay = "check";
    name = "Check";
  } else if (/american\s*express|(?<![a-z])amex(?![a-z])/.test(low)) {
    pay = "card";
    name = "American Express";
  } else if (/(?<![a-z])visa(?![a-z])/.test(low)) {
    pay = "card";
    name = "Visa";
  } else if (/master\s*card|(?<![a-z])mastercard(?![a-z])/.test(low)) {
    pay = "card";
    name = "Mastercard";
  } else if (/(?<![a-z])discover(?![a-z])/.test(low)) {
    pay = "card";
    name = "Discover";
  } else if (/(?<![a-z])(?:card|credit)(?![a-z])/.test(low)) {
    pay = "card";
    name = "Card";
  }
  let last4 = "";
  for (const line of text.split(/\n/)) {
    if (!/american\s*express|\bamex\b|\bvisa\b|mastercard|master\s*card|\bdiscover\b|\bdebit\b|payment\s*method/i.test(line)) {
      continue;
    }
    const mask = line.match(/[xX*•]{2,}[\s-]*(\d{4})\b/);
    const tail = line.match(/(?:-|–|—|\bending\b|\blast\s*4\b)\s*(\d{4})\b/i);
    const brand = line.match(
      /(?:american\s*express|amex|visa|mastercard|master\s*card|discover|debit)\b[^\d\n]{0,24}(\d{4})\b(?!\d)/i,
    );
    const hit = mask?.[1] || tail?.[1] || brand?.[1] || "";
    if (hit) {
      last4 = hit;
      break;
    }
  }
  const payLabel = name ? (last4 ? `${name} ····${last4}` : name) : last4 ? `····${last4}` : "";
  return { pay, payLabel, payLast4: last4 };
}

/**
 * Total, date, vendor, and payment off a receipt transcript.
 * Labeled Total / Amount due / Amount paid win. Otherwise the only currency
 * amount, or the largest when several unlabeled amounts are printed.
 */
export function readReceiptSlip(text: string): ReceiptSlip {
  const lines = String(text ?? "")
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const paid = payDetails(String(text ?? ""));
  const base = {
    vendor: slipVendorName(text),
    spentOn: toIsoDate(text),
    pay: paid.pay,
    payLast4: paid.payLast4,
    payLabel: paid.payLabel,
  };
  let bestRank = 9;
  let labeled = "";
  for (const line of lines) {
    const rank = labelRank(line);
    if (rank === null || rank >= bestRank) continue;
    bestRank = rank;
    labeled = line;
  }
  if (labeled) {
    const amounts = lineMoney(labeled);
    const amount = amounts[amounts.length - 1] || 0;
    return {
      ...base,
      amount,
      confidence: amount > 0 ? "labeled" : "none",
      amountCount: amount > 0 ? 1 : 0,
      evidence: amount > 0 ? labeled.slice(0, 200) : "",
    };
  }
  const found: { n: number; line: string }[] = [];
  for (const line of lines) {
    if (FALLBACK_SKIP.test(line) || SUBTOTAL.test(line)) continue;
    for (const n of lineMoney(line)) found.push({ n, line });
  }
  if (!found.length) {
    return { ...base, amount: 0, confidence: "none", amountCount: 0, evidence: "" };
  }
  const best = found.reduce((a, b) => (b.n > a.n ? b : a));
  const amountCount = new Set(found.map((hit) => hit.n.toFixed(2))).size;
  return {
    ...base,
    amount: best.n,
    confidence: "suggested",
    amountCount,
    evidence: best.line.slice(0, 200),
  };
}

/** Sentence under a suggested total. Empty when the total was labeled. */
export function suggestionHint(slip: ReceiptSlip): string {
  if (slip.confidence !== "suggested" || !(slip.amount > 0)) return "";
  const amount = slip.amount.toFixed(2);
  const which =
    slip.amountCount > 1
      ? `Suggested ${amount}, the largest of ${slip.amountCount} amounts. No Total line.`
      : `Suggested ${amount}. The receipt did not print a Total line.`;
  const bits = [slip.spentOn ? `Paid ${formatSlipDate(slip.spentOn)}` : "", slip.payLabel].filter(Boolean);
  const tail = bits.length ? ` ${bits.join(" · ")}.` : "";
  return `${which}${tail} Confirm, then accept.`;
}

function payLabelFrom(pay?: string, last4?: string): string {
  const names: Record<string, string> = { card: "Card", debit: "Debit", cash: "Cash", check: "Check" };
  const name = names[String(pay || "").toLowerCase()] || "";
  const tail = String(last4 ?? "").replace(/\D/g, "");
  const four = tail.length === 4 ? tail : "";
  if (name && four) return `${name} ····${four}`;
  return name || (four ? `····${four}` : "");
}

/**
 * What the expense card should show before accept.
 * A stored 0 total falls back to the slip. A conflicting read stays blank.
 */
export function expenseFieldSuggestions(
  ocr: string,
  facts?: {
    vendor?: string;
    amount?: number;
    spentOn?: string;
    pay?: string;
    payLast4?: string;
    suggested?: boolean;
    needsReview?: boolean;
    reviewReason?: string;
  } | null,
): {
  vendor: string;
  amount: number;
  spentOn: string;
  payLabel: string;
  suggested: boolean;
  hint: string;
  blocked: boolean;
} {
  const slip = readReceiptSlip(ocr || "");
  const blocked = receiptTotalBlocked(facts);
  const storedAmount = Number(facts?.amount) || 0;
  const storedVendor = stripReceiptVendor(facts?.vendor || "");
  const vendor = storedVendor || slip.vendor;
  const spentOn = toIsoDate(String(facts?.spentOn || "")) || slip.spentOn;
  const payLabel = slip.payLabel || payLabelFrom(facts?.pay, facts?.payLast4);
  let amount = 0;
  let suggested = false;
  if (!blocked) {
    if (storedAmount > 0) {
      amount = storedAmount;
      suggested =
        facts?.suggested === true || (slip.confidence === "suggested" && moneyClose(storedAmount, slip.amount));
    } else if (slip.amount > 0) {
      amount = slip.amount;
      suggested = slip.confidence === "suggested";
    }
  }
  return {
    vendor,
    amount,
    spentOn,
    payLabel,
    suggested,
    hint: suggested ? suggestionHint({ ...slip, amount, confidence: "suggested" }) : "",
    blocked,
  };
}

function cleanLast4(v: unknown): string {
  const s = String(v ?? "").replace(/\D/g, "");
  return s.length === 4 ? s : "";
}

function knownPay(pay: string): string | undefined {
  return (PAY_METHODS as readonly string[]).includes(pay) ? pay : undefined;
}

/**
 * Worker read -> stored receipt fields.
 * A labeled total that checks out is stored as read.
 * A lone or largest unlabeled amount is stored too, and marked as a suggestion.
 * A total that is not on the slip, or that disagrees with subtotal + tax or the card
 * line, is cleared. Vendor, date, and payment stay.
 * When subtotal + tax or a card line disagrees with the total, the amount is
 * left blank and the conflicting figures are stored for a person to check.
 * A missing subtotal, with the total and the tax already checked, still becomes
 * total minus tax and the read is flagged. Total and tax stay in that case.
 */
export function trustReceiptRead(f: ReceiptRead, raw: string): TrustedReceiptFacts {
  const amount = readMoney(f.amount);
  const evidence = String(f.evidence || "");
  const slip = readReceiptSlip(raw);
  const vendor = (stripReceiptVendor(String(f.vendor || "")) || String(f.vendor || "")).slice(0, 200);
  const spentOn = String(f.date || f.spentOn || "").slice(0, 40) || slip.spentOn;
  const pay = knownPay(String(f.pay || "").toLowerCase()) || knownPay(slip.pay);
  const payLast4 = cleanLast4(f.payLast4) || slip.payLast4;
  const subtotal = optionalMoney(f.subtotal);
  const tax = optionalMoney(f.tax);
  const prior = f.needsReview === true ? String(f.reviewReason || "").trim().slice(0, 120) : "";
  const shared = {
    vendor,
    spentOn,
    subtotal,
    tax,
    pay,
    ...(payLast4 ? { payLast4 } : {}),
    docKind: "receipt" as const,
  };
  const unusable = repeatedLoop(raw) || promptEcho(raw);
  const agrees = slip.amount > 0 && (!(amount > 0) || moneyClose(slip.amount, amount));
  const trusted = payableEvidence(amount, evidence, raw);
  const acceptLabeled = !unusable && !trusted && agrees && slip.confidence === "labeled";
  const suggest = !unusable && !trusted && !acceptLabeled && agrees && slip.confidence === "suggested";
  if (!trusted && !acceptLabeled && !suggest) {
    const reviewReason = joinReasons([prior, TOTAL_REVIEW_REASON]);
    return {
      ...shared,
      amount: 0,
      summary: TOTAL_REVIEW_SUMMARY,
      needsReview: true,
      reviewReason,
    };
  }
  if (suggest) {
    const conflict = receiptMoneyConflict({
      raw,
      amount: slip.amount,
      subtotal,
      tax,
      evidence: slip.evidence || evidence,
    });
    if (conflict) {
      const reviewReason = joinReasons([conflict, prior]);
      return {
        ...shared,
        amount: 0,
        summary: conflict.slice(0, 120),
        needsReview: true,
        reviewReason,
      };
    }
    return {
      ...shared,
      amount: slip.amount,
      summary: suggestionHint(slip).slice(0, 120),
      suggested: true,
      needsReview: true,
      reviewReason: joinReasons([prior, TOTAL_SUGGESTED_REASON]),
    };
  }
  const kept = acceptLabeled ? slip.amount : amount;
  const keptEvidence = acceptLabeled ? slip.evidence || evidence : evidence;
  const conflict = receiptMoneyConflict({ raw, amount: kept, subtotal, tax, evidence: keptEvidence });
  if (conflict) {
    const reviewReason = joinReasons([conflict, prior]);
    return {
      ...shared,
      amount: 0,
      summary: conflict.slice(0, 120),
      needsReview: true,
      reviewReason,
    };
  }
  const fixed = reconcileSubtotal(kept, subtotal, tax, raw, true);
  const reviewReason = joinReasons([prior, fixed.derived ? SUBTOTAL_DERIVED_REASON : undefined]);
  const flagged = fixed.derived || f.needsReview === true;
  return {
    ...shared,
    subtotal: fixed.subtotal,
    amount: kept,
    summary: keptEvidence.slice(0, 120),
    ...(flagged ? { needsReview: true as const, ...(reviewReason ? { reviewReason } : {}) } : {}),
  };
}

export type VendorReview = { vendor: string; needsReview: boolean; reviewReason?: string; vendorRejected?: string };

/**
 * Machine-read vendor -> what is stored. A bad or empty vendor is stored empty and flagged for a person;
 * nothing falls back to a line off the slip.
 */
export function reviewVendor(vendor: string | null | undefined, text = ""): VendorReview {
  const s = stripReceiptVendor(vendor ?? "");
  const why = vendorProblem(s, text);
  if (!why) return { vendor: s, needsReview: false };
  return {
    vendor: "",
    needsReview: true,
    reviewReason: VENDOR_REVIEW_REASON,
    ...(s ? { vendorRejected: s } : {}),
  };
}

/** A stored receipt needs a person to pick the vendor before it can be posted to a job. */
export function vendorNeedsPick(facts: { vendor?: string; needsReview?: boolean } | null | undefined, text = ""): boolean {
  if (!facts) return true;
  return facts.needsReview === true || vendorProblem(facts.vendor, text) !== null;
}

export const PAY_METHODS = ["card", "debit", "cash", "check"] as const;

export type ModalixFacts = {
  kind?: string;
  vendor?: string;
  date?: string;
  subtotal?: number | null;
  tax?: number | null;
  total?: number | null;
  pay?: string;
  evidence?: string;
};

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function normalizeModalixFacts(input: unknown): Required<ModalixFacts> {
  const f = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pay = String(f.pay ?? "")
    .trim()
    .toLowerCase();
  return {
    kind: String(f.kind ?? "").slice(0, 20),
    vendor: cleanVendor(String(f.vendor ?? "")),
    date: toIsoDate(String(f.date ?? "")),
    subtotal: num(f.subtotal),
    tax: num(f.tax),
    total: num(f.total ?? f.amount),
    pay: (PAY_METHODS as readonly string[]).includes(pay) ? pay : "",
    evidence: String(f.evidence ?? "").slice(0, 200),
  };
}

/**
 * Server-side gate on a Modalix read. Every check must pass before the read
 * can stand in for the 4090. The worker runs the same checks plus OCR confidence.
 */
export function gateModalixRead(
  f: Required<ModalixFacts>,
  raw: string,
): { pass: boolean; why: string[] } {
  const why: string[] = [];
  const total = f.total ?? 0;
  if (!(total > 0)) why.push("no total");
  else if (raw && !evidenceSupports(total, raw)) why.push("total not in the text");
  if (f.subtotal === null || f.tax === null) why.push("missing subtotal or tax");
  else if (total > 0 && Math.abs(f.subtotal + f.tax - total) > 0.011)
    why.push("subtotal+tax!=total");
  if (!f.date) why.push("no date");
  if (!f.pay) why.push("no pay method");
  if (!vendorLegible(f.vendor)) why.push("vendor illegible");
  return { pass: why.length === 0, why };
}

function vendorKey(s: string): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Per-field agreement between the 4090 result and the Modalix read (null = nothing to compare). */
export function compareReads(
  gpu: { vendor?: string; amount?: number; spentOn?: string },
  mdx: Required<ModalixFacts>,
): { amount: boolean | null; date: boolean | null; vendor: boolean | null } {
  const gAmt = Number(gpu.amount) || 0;
  const amount = gAmt > 0 && mdx.total !== null ? Math.abs(gAmt - mdx.total) < 0.005 : null;
  const gDate = toIsoDate(gpu.spentOn || "");
  const date = gDate && mdx.date ? gDate === mdx.date : null;
  const a = vendorKey(gpu.vendor || "");
  const b = vendorKey(mdx.vendor);
  const vendor = a && b ? a === b || a.includes(b) || b.includes(a) : null;
  return { amount, date, vendor };
}
