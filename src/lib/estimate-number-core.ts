/**
 * Shop estimate numbers: prefix, zero-pad, optional year, and a counter that
 * only moves forward. Pure rules. The database owns the counter.
 */

export const ESTIMATE_NUMBER_READ_ONLY =
  "Only an owner or an admin can change the number format.";

export const ESTIMATE_NUMBER_FORWARD =
  "The next number can only move forward.";

export const ESTIMATE_NUMBER_PREFIX_MAX = 12;
export const ESTIMATE_NUMBER_SEP_MAX = 3;
export const ESTIMATE_NUMBER_WIDTH_MAX = 12;
/** projects.seq is a 32-bit integer. The counter stops before it would not fit. */
export const ESTIMATE_SEQ_MAX = 2_147_483_647;

export type EstimateNumberFormat = {
  prefix: string;
  padWidth: number;
  /** Year after the number: E-0010-2026. */
  yearSuffix: boolean;
  yearSep: string;
  /** Year before the number: 2026-0001. Never combined with a year suffix. */
  yearFirst: boolean;
};

export type ParsedEstimateNumber = EstimateNumberFormat & { seq: number };

export type EstimateNumberDraft = EstimateNumberFormat & { nextSeq: number };

export const PLAIN_ESTIMATE_NUMBER_FORMAT: EstimateNumberFormat = {
  prefix: "",
  padWidth: 6,
  yearSuffix: true,
  yearSep: "-",
  yearFirst: false,
};

/** The job style the app used before shops chose a format: 2026-000001. */
export const PLAIN_JOB_NUMBER_FORMAT: EstimateNumberFormat = {
  prefix: "",
  padWidth: 6,
  yearSuffix: false,
  yearSep: "-",
  yearFirst: true,
};

/** Owner or admin. A developer or an estimate admin does not change this. */
export function canEditEstimateNumbers(me: { isOwner: boolean; role: string }): boolean {
  if (me.isOwner) return true;
  const role = me.role.trim().toLowerCase();
  return role === "owner" || role === "admin";
}

/** Calendar year in America/New_York, the same clock the estimate number uses. */
export function estimateYear(now = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
  }).formatToParts(now);
  return Number(parts.find((p) => p.type === "year")?.value ?? now.getFullYear());
}

export function formatEstimateNumber(format: EstimateNumberFormat, seq: number, year: number): string {
  const n = Math.max(0, Math.floor(Number(seq)) || 0);
  const body = String(n).padStart(Math.max(1, format.padWidth), "0");
  if (format.yearFirst) return `${year}${format.yearSep}${format.prefix}${body}`;
  if (!format.yearSuffix) return `${format.prefix}${body}`;
  return `${format.prefix}${body}${format.yearSep}${year}`;
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isLetter(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z");
}

/**
 * Read a number already on an estimate.
 * E-0010-2026 → prefix E-, width 4, year on, separator -.
 * 000111-2026 → the plain style (no prefix, width 6, year on).
 * Returns null when the text does not fit either shape.
 */
export function parseEstimateNumber(raw: string): ParsedEstimateNumber | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  return parseYearSuffix(s) ?? parseNoYear(s);
}

function parseYearSuffix(s: string): ParsedEstimateNumber | null {
  if (s.length < 6) return null;
  const yearTxt = s.slice(-4);
  if (![...yearTxt].every(isDigit)) return null;
  const year = Number(yearTxt);
  if (year < 1990 || year > 2100) return null;
  let rest = s.slice(0, -4);
  let sep = "";
  while (rest.length > 0 && sep.length < ESTIMATE_NUMBER_SEP_MAX && !isDigit(rest[rest.length - 1]!)) {
    sep = rest[rest.length - 1] + sep;
    rest = rest.slice(0, -1);
  }
  if (sep.length < 1 || rest.length < 1 || !isDigit(rest[rest.length - 1]!)) return null;
  return finish(rest, true, sep);
}

function parseNoYear(s: string): ParsedEstimateNumber | null {
  return finish(s, false, "-");
}

function finish(rest: string, yearSuffix: boolean, yearSep: string): ParsedEstimateNumber | null {
  let i = rest.length;
  while (i > 0 && isDigit(rest[i - 1]!)) i -= 1;
  const digits = rest.slice(i);
  const prefix = rest.slice(0, i);
  if (!digits || digits.length > ESTIMATE_NUMBER_WIDTH_MAX) return null;
  if ([...prefix].some(isDigit) || prefix.length > ESTIMATE_NUMBER_PREFIX_MAX) return null;
  return {
    prefix,
    padWidth: digits.length,
    yearSuffix,
    yearSep,
    yearFirst: false,
    seq: Number(digits),
  };
}

/** 2026-0001 or 2026-L001. Used for jobs. Estimate numbers keep the suffix reader. */
export function parseLeadingYearNumber(raw: string): ParsedEstimateNumber | null {
  const s = String(raw ?? "").trim();
  if (s.length < 6) return null;
  const yearTxt = s.slice(0, 4);
  if (![...yearTxt].every(isDigit)) return null;
  const year = Number(yearTxt);
  if (year < 1990 || year > 2100) return null;
  let rest = s.slice(4);
  let sep = "";
  // Punctuation after the year is the separator. Letters stay with the prefix (2026-L001).
  while (rest.length > 0 && sep.length < ESTIMATE_NUMBER_SEP_MAX && !isDigit(rest[0]!) && !isLetter(rest[0]!)) {
    sep += rest[0];
    rest = rest.slice(1);
  }
  if (sep.length < 1 || rest.length < 1) return null;
  let i = 0;
  while (i < rest.length && !isDigit(rest[i]!)) i += 1;
  const prefix = rest.slice(0, i);
  const digits = rest.slice(i);
  if (!digits || [...digits].some((ch) => !isDigit(ch))) return null;
  if (digits.length > ESTIMATE_NUMBER_WIDTH_MAX) return null;
  if ([...prefix].some(isDigit) || prefix.length > ESTIMATE_NUMBER_PREFIX_MAX) return null;
  return {
    prefix,
    padWidth: digits.length,
    yearSuffix: false,
    yearSep: sep,
    yearFirst: true,
    seq: Number(digits),
  };
}

/** Suffix form first, then a year at the front. */
export function parseJobNumber(raw: string): ParsedEstimateNumber | null {
  return parseEstimateNumber(raw) ?? parseLeadingYearNumber(raw);
}

export function formatsMatch(a: EstimateNumberFormat, b: EstimateNumberFormat): boolean {
  if (a.prefix !== b.prefix || a.padWidth !== b.padWidth) return false;
  if (Boolean(a.yearFirst) !== Boolean(b.yearFirst) || a.yearSuffix !== b.yearSuffix) return false;
  if (a.yearFirst || a.yearSuffix) return a.yearSep === b.yearSep;
  return true;
}

export type ExistingEstimateNumber = {
  number: string;
  createdAt?: string | null;
  id?: number;
};

function byRecent(a: ExistingEstimateNumber, b: ExistingEstimateNumber): number {
  const at = a.createdAt ?? "";
  const bt = b.createdAt ?? "";
  if (at !== bt) {
    if (!at) return 1;
    if (!bt) return -1;
    return at < bt ? 1 : -1;
  }
  return (b.id ?? 0) - (a.id ?? 0);
}

function rememberYear(years: Set<number>, text: string) {
  if (!/^\d{4}$/.test(text)) return;
  const year = Number(text);
  if (year >= 1990 && year <= 2100) years.add(year);
}

function yearsTouched(numbers: readonly string[], now: Date): number[] {
  const years = new Set<number>([estimateYear(now)]);
  for (const number of numbers) {
    if (number.length < 4) continue;
    rememberYear(years, number.slice(-4));
    rememberYear(years, number.slice(0, 4));
  }
  return [...years];
}

function collides(format: EstimateNumberFormat, seq: number, numbers: readonly string[], years: readonly number[]): boolean {
  const taken = new Set(numbers);
  if (!format.yearSuffix && !format.yearFirst) {
    return taken.has(formatEstimateNumber(format, seq, years[0] ?? estimateYear()));
  }
  return years.some((year) => taken.has(formatEstimateNumber(format, seq, year)));
}

/**
 * The format of the newest number, when it can be read.
 * Otherwise the plain style the app used before shops chose a format.
 * The counter is one past the highest matching sequence, and past any
 * number string the format would print. It does not use projects.seq.
 */
export function inferShopEstimateFormat(
  numbers: readonly ExistingEstimateNumber[],
  now = new Date(),
): { format: EstimateNumberFormat; nextSeq: number } {
  if (!numbers.length) return { format: { ...PLAIN_ESTIMATE_NUMBER_FORMAT }, nextSeq: 1 };
  const latest = parseEstimateNumber([...numbers].sort(byRecent)[0]!.number);
  const format: EstimateNumberFormat = latest
    ? {
        prefix: latest.prefix,
        padWidth: latest.padWidth,
        yearSuffix: latest.yearSuffix,
        yearSep: latest.yearSep,
        yearFirst: false,
      }
    : { ...PLAIN_ESTIMATE_NUMBER_FORMAT };
  return { format, nextSeq: nextSeqFor(format, numbers.map((row) => row.number), now) };
}

/**
 * The format of the newest job number, when it can be read.
 * A year at the front (2026-0001) counts. Otherwise the plain job style.
 * Existing job numbers are not rewritten.
 */
export function inferShopJobFormat(
  numbers: readonly ExistingEstimateNumber[],
  now = new Date(),
): { format: EstimateNumberFormat; nextSeq: number } {
  if (!numbers.length) return { format: { ...PLAIN_JOB_NUMBER_FORMAT }, nextSeq: 1 };
  const latest = parseJobNumber([...numbers].sort(byRecent)[0]!.number);
  const format: EstimateNumberFormat = latest
    ? {
        prefix: latest.prefix,
        padWidth: latest.padWidth,
        yearSuffix: latest.yearSuffix,
        yearSep: latest.yearSep,
        yearFirst: latest.yearFirst,
      }
    : { ...PLAIN_JOB_NUMBER_FORMAT };
  return { format, nextSeq: nextSeqFor(format, numbers.map((row) => row.number), now, parseJobNumber) };
}

export function nextSeqFor(
  format: EstimateNumberFormat,
  numbers: readonly string[],
  now = new Date(),
  parse: (raw: string) => ParsedEstimateNumber | null = parseEstimateNumber,
): number {
  let next = 1;
  for (const number of numbers) {
    const part = parse(number);
    if (!part || !formatsMatch(part, format)) continue;
    if (part.seq + 1 > next) next = part.seq + 1;
  }
  const years = yearsTouched(numbers, now);
  let guard = 0;
  while (next < ESTIMATE_SEQ_MAX && guard <= numbers.length + 1 && collides(format, next, numbers, years)) {
    next += 1;
    guard += 1;
  }
  return next;
}

export function normalizeEstimateNumberDraft(input: {
  prefix: string;
  padWidth: number;
  yearSuffix: boolean;
  yearSep: string;
  yearFirst?: boolean;
  nextSeq: number;
}): { ok: true; value: EstimateNumberDraft } | { ok: false; error: string } {
  const prefix = String(input.prefix ?? "").trim();
  if (prefix.length > ESTIMATE_NUMBER_PREFIX_MAX) {
    return { ok: false, error: `The prefix can be at most ${ESTIMATE_NUMBER_PREFIX_MAX} characters.` };
  }
  if (/[\r\n\0]/.test(prefix)) return { ok: false, error: "The prefix cannot contain a line break." };
  const padWidth = Math.floor(Number(input.padWidth));
  if (!Number.isInteger(padWidth) || padWidth < 1 || padWidth > ESTIMATE_NUMBER_WIDTH_MAX) {
    return { ok: false, error: `Digits must be from 1 to ${ESTIMATE_NUMBER_WIDTH_MAX}.` };
  }
  let yearSep = String(input.yearSep ?? "").trim();
  if (/[\r\n\0]/.test(yearSep)) return { ok: false, error: "The year separator cannot contain a line break." };
  if (yearSep.length > ESTIMATE_NUMBER_SEP_MAX) {
    return { ok: false, error: `The year separator can be at most ${ESTIMATE_NUMBER_SEP_MAX} characters.` };
  }
  const yearFirst = Boolean(input.yearFirst);
  if (input.yearSuffix && yearFirst) {
    return { ok: false, error: "The year can't sit both before and after the number." };
  }
  if ((input.yearSuffix || yearFirst) && yearSep.length < 1) {
    return { ok: false, error: "Add a separator between the number and the year." };
  }
  if (!yearSep) yearSep = "-";
  const nextSeq = Math.floor(Number(input.nextSeq));
  if (!Number.isInteger(nextSeq) || nextSeq < 1 || nextSeq > ESTIMATE_SEQ_MAX) {
    return { ok: false, error: "The next number has to be a whole number." };
  }
  return {
    ok: true,
    value: {
      prefix,
      padWidth,
      yearSuffix: Boolean(input.yearSuffix) && !yearFirst,
      yearSep,
      yearFirst,
      nextSeq,
    },
  };
}

/**
 * Save rule. A field left on the value the screen loaded does not pull the
 * counter backward when another estimate was numbered in the meantime.
 * A lower number than the counter is rejected.
 */
export type WonAssignment = {
  jobNumber: string;
  estimateNumber: string;
  allocated: boolean;
};

type WonQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * Give a won estimate its job number, once.
 * `allocate` runs only when this project has no job number yet. A second call,
 * a retry, or a status put back to estimate keeps the stored number.
 */
export async function assignWonJobNumberWith(
  query: WonQuery,
  allocate: () => Promise<{ seq: number; number: string }>,
  projectId: number,
  shopId: string,
): Promise<WonAssignment> {
  const locked = await query<{ number: string; estimate_number: string | null; user_id: string }>(
    `select number, estimate_number, user_id from projects where id = $1 for update`,
    [projectId],
  );
  const row = locked[0];
  if (!row) throw new Error("Estimate not found");
  if (row.estimate_number) {
    return { jobNumber: row.number, estimateNumber: row.estimate_number, allocated: false };
  }
  const owner = row.user_id;
  const jobsReady = await query<{ t: string | null }>(`select to_regclass('public.field_jobs')::text as t`);
  for (let i = 0; i < 8; i += 1) {
    const taken = await allocate();
    const clash = await query<{ id: number }>(
      `select id from projects
        where user_id = $1 and id <> $2 and (number = $3 or estimate_number = $3)
        limit 1`,
      [owner, projectId, taken.number],
    );
    if (clash[0]) continue;
    if (jobsReady[0]?.t) {
      const used = await query<{ id: number }>(
        `select id from field_jobs
          where number = $2
            and coalesce(nullif(btrim(shop_id), ''), user_id) = $1
          limit 1`,
        [shopId, taken.number],
      );
      if (used[0]) continue;
    }
    const updated = await query<{ number: string; estimate_number: string }>(
      `update projects
          set estimate_number = number,
              number = $2,
              seq = $3
        where id = $1
          and estimate_number is null
        returning number, estimate_number`,
      [projectId, taken.number, taken.seq],
    );
    if (updated[0]) {
      return {
        jobNumber: updated[0].number,
        estimateNumber: updated[0].estimate_number,
        allocated: true,
      };
    }
    const again = await query<{ number: string; estimate_number: string | null }>(
      `select number, estimate_number from projects where id = $1`,
      [projectId],
    );
    if (again[0]?.estimate_number) {
      return { jobNumber: again[0].number, estimateNumber: again[0].estimate_number, allocated: false };
    }
  }
  throw new Error("Could not take the next job number.");
}

export function nextSeqAfterSave(current: number, submitted: number, baseline: number): number | null {
  if (!Number.isInteger(submitted) || submitted < 1 || submitted > ESTIMATE_SEQ_MAX) return null;
  if (!Number.isInteger(current) || !Number.isInteger(baseline)) return null;
  if (submitted === baseline) return current;
  if (submitted < current) return null;
  return submitted;
}

/**
 * One statement. A stale counter jumps to one past the highest number of this
 * kind that already matches the shop's format, then takes that value. Job
 * numbers count on field jobs and on projects (a won estimate keeps its job
 * number on projects.number). A counter that is already ahead stays ahead.
 * The sequence comes from the number text, not from projects.seq. Callers
 * retry the insert on a unique clash.
 */
export const ALLOCATE_INCREMENT_SQL = `
update estimate_number_formats
set next_seq = greatest(
  next_seq,
  coalesce(
    case
      when kind = 'job' then (
        select max(i.seq) + 1
          from (
            select j.number as n
              from field_jobs j
             where coalesce(nullif(btrim(j.shop_id), ''), j.user_id) = estimate_number_formats.shop_id
            union
            select p.number
              from projects p
             where (
               p.user_id = estimate_number_formats.shop_id
               or exists (
                 select 1 from employees e
                  where e.shop_id = estimate_number_formats.shop_id
                    and e.user_id = p.user_id
               )
             )
               and p.number is not null
               and btrim(p.number) <> ''
            union
            select p.estimate_number
              from projects p
             where (
               p.user_id = estimate_number_formats.shop_id
               or exists (
                 select 1 from employees e
                  where e.shop_id = estimate_number_formats.shop_id
                    and e.user_id = p.user_id
               )
             )
               and p.estimate_number is not null
               and btrim(p.estimate_number) <> ''
          ) nums
          cross join lateral job_number_infer(nums.n) i
         where i.pad_width = estimate_number_formats.pad_width
           and coalesce(i.prefix, '') = estimate_number_formats.prefix
           and coalesce(i.year_suffix, false) = estimate_number_formats.year_suffix
           and coalesce(i.year_first, false) = estimate_number_formats.year_first
           and (
             (not estimate_number_formats.year_suffix and not estimate_number_formats.year_first)
             or coalesce(i.year_sep, '') = estimate_number_formats.year_sep
           )
      )
      else (
        select max(i.seq) + 1
          from (
            select coalesce(p.estimate_number, p.number) as n
              from projects p
             where p.user_id = estimate_number_formats.shop_id
            union
            select p.number
              from projects p
             where p.user_id = estimate_number_formats.shop_id
               and p.estimate_number is not null
          ) nums
          cross join lateral estimate_number_infer(nums.n) i
         where not estimate_number_formats.year_first
           and i.pad_width = estimate_number_formats.pad_width
           and coalesce(i.prefix, '') = estimate_number_formats.prefix
           and coalesce(i.year_suffix, false) = estimate_number_formats.year_suffix
           and (
             not estimate_number_formats.year_suffix
             or coalesce(i.year_sep, '') = estimate_number_formats.year_sep
           )
      )
    end,
    next_seq
  )
) + 1
where shop_id = $1
  and kind = $2
  and next_seq <= 2147483647
returning next_seq - 1 as allocated, prefix, pad_width, year_suffix, year_sep, year_first
`;

/**
 * $8 is the submitted next number. $9 is the next number the screen loaded.
 * Leaving the field alone keeps the live counter. A lower number updates nothing.
 */
export const SAVE_ESTIMATE_NUMBER_SQL = `
update estimate_number_formats
set prefix = $3,
    pad_width = $4,
    year_suffix = $5,
    year_sep = $6,
    year_first = $7,
    next_seq = case when $8::bigint = $9::bigint then next_seq else $8::bigint end
where shop_id = $1
  and kind = $2
  and ($8::bigint = $9::bigint or next_seq <= $8::bigint)
returning prefix, pad_width, year_suffix, year_sep, year_first, next_seq
`;
