import {
  NoticeError,
  audienceError,
  inAudience,
  type Audience,
  type AudienceSpec,
  type Query,
  type RosterPerson,
} from "./audience.ts";
import { assertModuleEdit, type ModuleCaller } from "./module-grant-core.ts";

export const SEVERITIES = ["info", "warning", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const NOTICE_TYPES = ["general", "timesheet"] as const;
export type NoticeType = (typeof NOTICE_TYPES)[number];

export type BannerInput = {
  message: string;
  severity: Severity;
  audience: Audience;
  role?: string;
  department?: string;
  people?: string[];
  startsAt: string;
  endsAt: string;
  timesheet: boolean;
  weekStart?: string;
};

export type BannerCard = {
  id: number;
  message: string;
  severity: Severity;
  audience: Audience;
  role: string;
  department: string;
  startsAt: string;
  endsAt: string;
  createdBy: string;
  createdName: string;
  noticeType: NoticeType;
  rule: "" | "timesheet";
  weekStart: string;
  live: boolean;
};

export type BannerStrip = {
  id: number;
  message: string;
  severity: Severity;
  noticeType: NoticeType;
  createdBy: string;
  createdName: string;
};

export type MuteRow = { kind: "sender" | "type"; key: string; label: string };

const MESSAGE_MAX = 280;

function clean(raw: unknown, max: number, label: string): string {
  const text = String(raw ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
  if (!text) throw new NoticeError(`${label} is required.`);
  if (text.length > max) throw new NoticeError(`${label} is too long.`);
  return text;
}

function specOf(input: BannerInput): AudienceSpec {
  return {
    audience: input.audience,
    role: (input.role ?? "").trim(),
    department: (input.department ?? "").trim(),
    people: [...new Set((input.people ?? []).map((id) => id.trim()).filter(Boolean))],
  };
}

type BannerRow = {
  id: number | string;
  message: string;
  severity: Severity;
  audience: Audience;
  audience_role: string;
  audience_department: string;
  starts_at: string | Date;
  ends_at: string | Date;
  created_by: string;
  created_name: string;
  notice_type: NoticeType;
  rule: string;
  week_start: string | Date | null;
};

const iso = (v: string | Date) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

function day(v: string | Date | null): string {
  if (!v) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

export async function createBanner(q: Query, shopId: string, userId: string, name: string, input: BannerInput): Promise<{ id: number }> {
  const message = clean(input.message, MESSAGE_MAX, "Message");
  if (!SEVERITIES.includes(input.severity)) throw new NoticeError("Pick a color.");
  const spec = specOf(input);
  const why = audienceError(spec);
  if (why) throw new NoticeError(why);
  const start = new Date(input.startsAt);
  const end = new Date(input.endsAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new NoticeError("Start and end need a date and time.");
  if (end.getTime() <= start.getTime()) throw new NoticeError("End must be after start.");
  const timesheet = input.timesheet === true;
  let weekStart = "";
  if (timesheet) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.weekStart ?? "")) throw new NoticeError("Pick the timesheet week.");
    weekStart = input.weekStart!;
  }
  const rows = await q<{ id: number | string }>(
    `insert into banner (
       shop_id, message, severity, audience, audience_role, audience_department,
       starts_at, ends_at, created_by, created_name, notice_type, rule, week_start
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [
      shopId,
      message,
      input.severity,
      spec.audience,
      spec.role,
      spec.department,
      start.toISOString(),
      end.toISOString(),
      userId,
      name,
      timesheet ? "timesheet" : "general",
      timesheet ? "timesheet" : "",
      weekStart || null,
    ],
  );
  const id = Number(rows[0]?.id);
  for (const personId of spec.people) {
    await q(`insert into banner_person (banner_id, user_id) values ($1, $2) on conflict do nothing`, [id, personId]);
  }
  return { id };
}

/** Posting a banner is a write. View can read the board. Edit and admin can post. */
export async function createBannerFor(
  me: ModuleCaller,
  q: Query,
  shopId: string,
  userId: string,
  name: string,
  input: BannerInput,
): Promise<{ id: number }> {
  assertModuleEdit(me, "banners", "Banners");
  return createBanner(q, shopId, userId, name, input);
}

async function rowsFor(q: Query, shopId: string): Promise<{ rows: BannerRow[]; people: Map<number, string[]> }> {
  const rows = await q<BannerRow>(
    `select id, message, severity, audience, audience_role, audience_department, starts_at, ends_at,
            created_by, created_name, notice_type, rule, week_start
     from banner where shop_id = $1 order by starts_at desc, id desc`,
    [shopId],
  );
  const people = new Map<number, string[]>();
  if (rows.length) {
    const links = await q<{ banner_id: number | string; user_id: string }>(
      `select banner_id, user_id from banner_person where banner_id = any($1::bigint[])`,
      [rows.map((row) => Number(row.id))],
    );
    for (const link of links) {
      const id = Number(link.banner_id);
      const list = people.get(id) ?? [];
      list.push(link.user_id);
      people.set(id, list);
    }
  }
  return { rows, people };
}

function toCard(row: BannerRow, now: Date): BannerCard {
  const startsAt = iso(row.starts_at);
  const endsAt = iso(row.ends_at);
  const t = now.getTime();
  return {
    id: Number(row.id),
    message: row.message,
    severity: row.severity,
    audience: row.audience,
    role: row.audience_role,
    department: row.audience_department,
    startsAt,
    endsAt,
    createdBy: row.created_by,
    createdName: row.created_name || "Someone",
    noticeType: row.notice_type,
    rule: row.rule === "timesheet" ? "timesheet" : "",
    weekStart: day(row.week_start),
    live: t >= new Date(startsAt).getTime() && t < new Date(endsAt).getTime(),
  };
}

export async function listBanners(q: Query, shopId: string, now = new Date()): Promise<BannerCard[]> {
  const { rows } = await rowsFor(q, shopId);
  return rows.map((row) => toCard(row, now));
}

export function isMuted(banner: { createdBy: string; noticeType: string }, mutes: readonly { kind: string; key: string }[]): boolean {
  return mutes.some((mute) => (mute.kind === "sender" && mute.key === banner.createdBy) || (mute.kind === "type" && mute.key === banner.noticeType));
}

async function enteredWeek(q: Query, userId: string, weekStart: string): Promise<boolean> {
  const rows = await q(
    `select 1 from time_segments
     where user_id = $1 and work_date >= $2::date and work_date < ($2::date + interval '7 days')
     limit 1`,
    [userId, weekStart],
  );
  return rows.length > 0;
}

export async function activeBanners(q: Query, shopId: string, userId: string, person: RosterPerson, now = new Date()): Promise<BannerStrip[]> {
  const { rows, people } = await rowsFor(q, shopId);
  const mutes = await q<{ kind: string; mute_key: string }>(
    `select kind, mute_key from banner_mute where shop_id = $1 and user_id = $2`,
    [shopId, userId],
  );
  const out: BannerStrip[] = [];
  for (const row of rows) {
    const card = toCard(row, now);
    if (!card.live) continue;
    const spec: AudienceSpec = {
      audience: card.audience,
      role: card.role,
      department: card.department,
      people: people.get(card.id) ?? [],
    };
    if (!inAudience(person, spec)) continue;
    if (isMuted(card, mutes.map((mute) => ({ kind: mute.kind, key: mute.mute_key })))) continue;
    if (card.rule === "timesheet") {
      if (!card.weekStart) continue;
      if (await enteredWeek(q, userId, card.weekStart)) continue;
    }
    out.push({
      id: card.id,
      message: card.message,
      severity: card.severity,
      noticeType: card.noticeType,
      createdBy: card.createdBy,
      createdName: card.createdName,
    });
  }
  return out;
}

export async function muteBanner(q: Query, shopId: string, userId: string, kind: "sender" | "type", key: string): Promise<void> {
  const muteKey = key.trim();
  if (kind !== "sender" && kind !== "type") throw new NoticeError("Unknown mute.");
  if (!muteKey) throw new NoticeError("Nothing to mute.");
  if (kind === "type" && muteKey !== "general" && muteKey !== "timesheet") throw new NoticeError("Unknown notice type.");
  await q(
    `insert into banner_mute (shop_id, user_id, kind, mute_key) values ($1, $2, $3, $4) on conflict do nothing`,
    [shopId, userId, kind, muteKey],
  );
}

export async function unmuteBanner(q: Query, shopId: string, userId: string, kind: "sender" | "type", key: string): Promise<void> {
  await q(`delete from banner_mute where shop_id = $1 and user_id = $2 and kind = $3 and mute_key = $4`, [shopId, userId, kind, key]);
}

export async function listMutes(q: Query, shopId: string, userId: string): Promise<MuteRow[]> {
  const rows = await q<{ kind: "sender" | "type"; mute_key: string; name: string | null }>(
    `select m.kind, m.mute_key, e.name
     from banner_mute m
     left join employees e on m.kind = 'sender' and e.shop_id = m.shop_id and e.user_id = m.mute_key
     where m.shop_id = $1 and m.user_id = $2
     order by m.kind, m.mute_key`,
    [shopId, userId],
  );
  return rows.map((row) => ({
    kind: row.kind,
    key: row.mute_key,
    label: row.kind === "type" ? (row.mute_key === "timesheet" ? "Timesheet notices" : "General notices") : (row.name || "").trim() || "Someone",
  }));
}
