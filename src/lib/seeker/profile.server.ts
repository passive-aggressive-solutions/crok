/**
 * Seeker profile + resume storage (server-only). Uses the seeker pool tables from 0072/0073 only.
 *
 * Upload flow: refuse unless a virus scanner is configured -> validate type/size by magic bytes
 * -> encrypt (recruit-file-crypto) -> insert as 'quarantine' -> scan now -> on 'clean' extract
 * text, redact PII, reindex. A file is never stored unscanned. The hourly sweep still retries
 * files that were quarantined before scanning was required.
 */
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { getSql } from "@/lib/db";
import { putModuleFile, requireSealedStore } from "@/lib/module-volume";
import { safeFilename, validateResume, RESUME_TYPES } from "@/lib/recruit-ats-core";
import { resumeStorageReady, seal, unseal } from "@/lib/recruit-file-crypto";
import { requireCleanUpload } from "@/lib/file-scan";
import { scanBytes, scannerConfigured } from "@/lib/recruit-scan.server";
import { RESUME_SCAN_REQUIRED } from "@/lib/seeker-resume-core";
import {
  MAX_FILES,
  buildSearchText,
  docxXmlToText,
  expiresFrom,
  expiryAction,
  redactPii,
  RESUME_TEXT_MAX,
  type Availability,
  type ProfileInput,
  type RemotePref,
  type Visibility,
} from "./profile-core";

type Sql = Awaited<ReturnType<typeof getSql>>;

export type ProfileRow = {
  headline: string; summary: string; city: string; state: string; remote: RemotePref;
  years_experience: number; availability: Availability; willing_to_relocate: boolean;
  visibility: Visibility; last_active_at: string; expires_at: string; updated_at: string;
};
export type FileRow = { id: number; filename: string; mime: string; size: number; scan_status: string; created_at: string; has_text: boolean };

export async function seekerProfileReady(sql: Sql): Promise<boolean> {
  const r = await sql.query<{ a: string | null }>(`select to_regclass('seeker_profile')::text as a`);
  return Boolean(r[0]?.a);
}

export async function loadProfile(sql: Sql, seekerId: string) {
  const [p, skills, certs, files] = await Promise.all([
    sql.query<ProfileRow>(`select headline, summary, city, state, remote, years_experience, availability, willing_to_relocate, visibility, last_active_at, expires_at, updated_at from seeker_profile where seeker_id = $1`, [seekerId]),
    sql.query<{ name: string; years: number | null }>(`select name, years from seeker_skill where seeker_id = $1 order by id`, [seekerId]),
    sql.query<{ name: string; issuer: string; expires_on: string | null }>(`select name, issuer, expires_on::text from seeker_cert where seeker_id = $1 order by id`, [seekerId]),
    sql.query<FileRow>(`select id, filename, mime, size, scan_status, created_at, (text_redacted <> '') as has_text from seeker_file where seeker_id = $1 order by id desc`, [seekerId]),
  ]);
  return {
    profile: p[0] ?? null,
    skills,
    certs: certs.map((c) => ({ name: c.name, issuer: c.issuer, expiresOn: c.expires_on })),
    files,
  };
}

async function resumeText(sql: Sql, seekerId: string): Promise<string> {
  const r = await sql.query<{ t: string }>(`select coalesce(string_agg(text_redacted, E'\n' order by id), '') as t from seeker_file where seeker_id = $1 and scan_status = 'clean'`, [seekerId]);
  return r[0]?.t ?? "";
}

/** Rebuild search_text / search_tsv from the saved profile and clean resume text. */
export async function reindex(sql: Sql, seekerId: string, name = ""): Promise<void> {
  const { profile, skills, certs } = await loadProfile(sql, seekerId);
  if (!profile) return;
  const text = buildSearchText({ headline: profile.headline, summary: profile.summary, city: profile.city, state: profile.state, skills, certs }, await resumeText(sql, seekerId), name);
  await sql.query(`update seeker_profile set search_text = $2, search_tsv = to_tsvector('english', $2) where seeker_id = $1`, [seekerId, text]);
}

/** Any profile save or upload counts as activity and pushes expiry out 12 months. */
async function touch(sql: Sql, seekerId: string): Promise<void> {
  const now = new Date();
  await sql.query(`update seeker_profile set last_active_at = $2, expires_at = $3, expiry_warned_at = null where seeker_id = $1`, [seekerId, now, expiresFrom(now)]);
}

export async function saveProfile(sql: Sql, seekerId: string, name: string, p: ProfileInput): Promise<void> {
  const now = new Date();
  await sql.query(
    `insert into seeker_profile (seeker_id, headline, summary, city, state, remote, years_experience, availability, willing_to_relocate, visibility, last_active_at, expires_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$11)
     on conflict (seeker_id) do update set headline = excluded.headline, summary = excluded.summary, city = excluded.city, state = excluded.state,
       remote = excluded.remote, years_experience = excluded.years_experience, availability = excluded.availability,
       willing_to_relocate = excluded.willing_to_relocate, visibility = excluded.visibility, last_active_at = excluded.last_active_at,
       expires_at = excluded.expires_at, expiry_warned_at = null, updated_at = excluded.updated_at`,
    [seekerId, p.headline, p.summary, p.city, p.state, p.remote, p.yearsExperience, p.availability, p.willingToRelocate, p.visibility, now, expiresFrom(now)],
  );
  await sql.query(`delete from seeker_skill where seeker_id = $1`, [seekerId]);
  for (const s of p.skills) await sql.query(`insert into seeker_skill (seeker_id, name, years) values ($1,$2,$3) on conflict do nothing`, [seekerId, s.name, s.years]);
  await sql.query(`delete from seeker_cert where seeker_id = $1`, [seekerId]);
  for (const c of p.certs) await sql.query(`insert into seeker_cert (seeker_id, name, issuer, expires_on) values ($1,$2,$3,$4)`, [seekerId, c.name, c.issuer, c.expiresOn]);
  await reindex(sql, seekerId, name);
}

/* ---------- text extraction ---------- */

/** Pull word/document.xml out of a .docx (zip) using the central directory. No external deps. */
export function docxDocumentXml(buf: Buffer): string | null {
  const min = Math.max(0, buf.length - 65_557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    if (name === "word/document.xml") {
      if (usize > 20 * 1024 * 1024) return null; // zip bomb guard
      const lnlen = buf.readUInt16LE(local + 26);
      const lelen = buf.readUInt16LE(local + 28);
      const start = local + 30 + lnlen + lelen;
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data.toString("utf8");
      if (method === 8) return inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 }).toString("utf8");
      return null;
    }
    p += 46 + nlen + elen + clen;
  }
  return null;
}

export async function extractResumeText(bytes: Buffer, mime: string): Promise<string> {
  try {
    if (mime === RESUME_TYPES.pdf) {
      const { extractText } = await import("unpdf");
      const r = await extractText(new Uint8Array(bytes), { mergePages: true });
      return String(Array.isArray(r.text) ? r.text.join("\n") : r.text).slice(0, RESUME_TEXT_MAX * 2);
    }
    if (mime === RESUME_TYPES.docx) {
      const xml = docxDocumentXml(bytes);
      return xml ? docxXmlToText(xml).slice(0, RESUME_TEXT_MAX * 2) : "";
    }
  } catch (e) {
    console.error("[crok-careers] resume text extract failed:", (e as Error).message);
  }
  return "";
}

/* ---------- upload / scan ---------- */

async function seekerCipher(sql: Sql, seekerId: string, volumeKey: string | null, dataEnc: string | null): Promise<string | null> {
  if (dataEnc) return dataEnc;
  if (!volumeKey) return null;
  const store = await requireSealedStore(sql, "recruit", seekerId);
  return store.get(volumeKey);
}

export type UploadResult = { ok: true; status: string } | { ok: false; error: string; status?: number };

export async function uploadResume(sql: Sql, seekerId: string, name: string, filename: string, bytes: Buffer): Promise<UploadResult> {
  if (!scannerConfigured()) return { ok: false, error: RESUME_SCAN_REQUIRED, status: 503 };
  if (!resumeStorageReady()) return { ok: false, error: "Resume upload isn't open yet. Please try again soon.", status: 503 };
  const check = validateResume(filename, bytes.length, bytes.subarray(0, 8));
  if ("error" in check) return { ok: false, error: check.error };
  const n = await sql.query<{ n: number }>(`select count(*)::int as n from seeker_file where seeker_id = $1`, [seekerId]);
  if ((n[0]?.n ?? 0) >= MAX_FILES) return { ok: false, error: `You can keep up to ${MAX_FILES} resumes. Delete one first.` };
  const sha = createHash("sha256").update(bytes).digest("hex");
  let volumeKey: string;
  try {
    await requireCleanUpload(bytes);
    const sealed = await seal(bytes);
    const put = await putModuleFile(sql, { moduleId: "recruit", shopId: seekerId, bytes: Buffer.from(sealed, "utf8"), scan: false });
    volumeKey = put.id;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Resume storage is not ready.", status: 409 };
  }
  const ins = await sql.query<{ id: number }>(
    `insert into seeker_file (seeker_id, filename, mime, size, sha256, scan_status, storage, data_enc, volume_key) values ($1,$2,$3,$4,$5,'quarantine','volume',null,$6) returning id`,
    [seekerId, safeFilename(filename), RESUME_TYPES[check.kind], bytes.length, sha, volumeKey],
  );
  await touch(sql, seekerId);
  const status = await scanSeekerFile(sql, ins[0]!.id, name, bytes);
  return { ok: true, status: status ?? "quarantine" };
}

/** Scan one quarantined file; on clean, extract + redact text and reindex. */
export async function scanSeekerFile(sql: Sql, fileId: number, name = "", plain?: Buffer): Promise<string | null> {
  if (!scannerConfigured()) return null;
  const r = await sql.query<{ seeker_id: string; filename: string; mime: string; data_enc: string | null; volume_key: string | null }>(
    `select seeker_id, filename, mime, data_enc, volume_key from seeker_file where id = $1`,
    [fileId],
  );
  const f = r[0];
  const cipher = f ? await seekerCipher(sql, f.seeker_id, f.volume_key, f.data_enc) : null;
  if (!f || (!plain && !cipher)) return null;
  const bytes = plain ?? (await unseal(cipher!));
  const result = await scanBytes(bytes, f.filename);
  if (!result) return null;
  if (result === "infected") {
    // Never keep infected bytes around.
    await sql.query(`update seeker_file set scan_status = 'infected', scanned_at = now(), data_enc = null, text_redacted = '' where id = $1`, [fileId]);
    return result;
  }
  if (result === "error") {
    await sql.query(`update seeker_file set scan_status = 'error', scanned_at = now() where id = $1`, [fileId]);
    return result;
  }
  let who = name;
  if (!who) who = (await sql.query<{ name: string }>(`select "name" from seeker_user where "id" = $1`, [f.seeker_id]))[0]?.name ?? "";
  const text = redactPii(await extractResumeText(bytes, f.mime), who);
  await sql.query(`update seeker_file set scan_status = 'clean', scanned_at = now(), text_redacted = $2 where id = $1`, [fileId, text]);
  await reindex(sql, f.seeker_id, who);
  return result;
}

export async function deleteResume(sql: Sql, seekerId: string, fileId: number): Promise<boolean> {
  const r = await sql.query<{ id: number }>(`delete from seeker_file where id = $1 and seeker_id = $2 returning id`, [fileId, seekerId]);
  if (r.length) await reindex(sql, seekerId);
  return r.length > 0;
}

/** Download your own resume. Only clean files; quarantined/infected never leave the server. */
export async function readOwnResume(sql: Sql, seekerId: string, fileId: number): Promise<{ filename: string; mime: string; bytes: Buffer } | null> {
  const r = await sql.query<{ filename: string; mime: string; data_enc: string | null; volume_key: string | null }>(
    `select filename, mime, data_enc, volume_key from seeker_file where id = $1 and seeker_id = $2 and scan_status = 'clean'`,
    [fileId, seekerId],
  );
  const cipher = r[0] ? await seekerCipher(sql, seekerId, r[0].volume_key, r[0].data_enc) : null;
  if (!cipher) return null;
  return { filename: r[0]!.filename, mime: r[0]!.mime, bytes: await unseal(cipher) };
}

/** Delete profile, skills, certs and resumes; the account itself stays. */
export async function deleteProfileData(sql: Sql, seekerId: string): Promise<void> {
  await sql.query(`delete from seeker_file where seeker_id = $1`, [seekerId]);
  await sql.query(`delete from seeker_skill where seeker_id = $1`, [seekerId]);
  await sql.query(`delete from seeker_cert where seeker_id = $1`, [seekerId]);
  await sql.query(`delete from seeker_profile where seeker_id = $1`, [seekerId]);
}

/** Everything we hold about a seeker, as JSON (resume bytes are listed, downloadable separately). */
export async function exportSeekerData(sql: Sql, seekerId: string) {
  const user = (await sql.query<Record<string, unknown>>(`select "id", "name", "email", "emailVerified", "twoFactorEnabled", "createdAt" from seeker_user where "id" = $1`, [seekerId]))[0] ?? null;
  const { profile, skills, certs } = await loadProfile(sql, seekerId);
  const files = await sql.query(`select id, filename, mime, size, sha256, scan_status, scanned_at, created_at, text_redacted from seeker_file where seeker_id = $1 order by id`, [seekerId]);
  const consent = await sql.query(`select consent_version, purpose, created_at from seeker_consent where seeker_id = $1 order by id`, [seekerId]);
  const sessions = await sql.query(`select "createdAt", "expiresAt", "userAgent" from seeker_session where "userId" = $1 order by "createdAt"`, [seekerId]);
  return { exported_at: new Date().toISOString(), account: user, profile, skills, certifications: certs, resumes: files, consent, sessions };
}

/* ---------- sweep (cron) ---------- */

export async function seekerSweep(opts: { scanLimit?: number; now?: Date; warn?: (seekerId: string, email: string, expiresAt: Date) => Promise<void> } = {}) {
  const sql = await getSql();
  if (!(await seekerProfileReady(sql))) return { ready: false };
  let scanned = 0;
  if (scannerConfigured()) {
    const rows = await sql.query<{ id: number }>(
      `select id from seeker_file where scan_status in ('quarantine','error') and (data_enc is not null or coalesce(volume_key, '') <> '') order by id limit $1`,
      [opts.scanLimit ?? 25],
    );
    for (const row of rows) {
      await scanSeekerFile(sql, row.id).catch((e) => console.error("[crok-careers] seeker scan failed:", (e as Error).message));
      scanned++;
    }
  }
  const now = opts.now ?? new Date();
  const due = await sql.query<{ seeker_id: string; email: string; expires_at: string; expiry_warned_at: string | null; visibility: Visibility }>(
    `select p.seeker_id, u."email" as email, p.expires_at, p.expiry_warned_at, p.visibility from seeker_profile p join seeker_user u on u."id" = p.seeker_id
     where p.expires_at < $1::timestamptz + interval '31 days' limit 500`,
    [now],
  );
  const counts = { warned: 0, hidden: 0, purged: 0 };
  for (const d of due) {
    const a = expiryAction({ expiresAt: new Date(d.expires_at), warnedAt: d.expiry_warned_at ? new Date(d.expiry_warned_at) : null, visibility: d.visibility }, now);
    if (a === "warn") {
      await opts.warn?.(d.seeker_id, d.email, new Date(d.expires_at)).catch((e) => console.error("[crok-careers] expiry mail failed:", (e as Error).message));
      await sql.query(`update seeker_profile set expiry_warned_at = $2 where seeker_id = $1`, [d.seeker_id, now]);
      counts.warned++;
    } else if (a === "hide") {
      await sql.query(`update seeker_profile set visibility = 'hidden' where seeker_id = $1`, [d.seeker_id]);
      counts.hidden++;
    } else if (a === "purge") {
      await deleteProfileData(sql, d.seeker_id);
      counts.purged++;
    }
  }
  return { ready: true, scanned, ...counts };
}
