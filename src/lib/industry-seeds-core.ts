/**
 * New job by industry: when a job opens, seed its standard cost codes (CSI MasterFormat style)
 * and starter documents for the industry picked, then record it so the industry stays locked.
 * Each shop can replace the defaults per industry. Pure core over a Query (tested on PGLite).
 */

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
export class SeedError extends Error {}

export type SeedCode = { code: string; description: string };
export type SeedDoc = {
  folder: string;
  filename: string;
  body: string;
  contentType?: string;
  size?: number;
  hostId?: string;
  sha256?: string;
  volumeId?: number | null;
};

/** A starter file already on the files host. Seeding copies it through the job upload path. */
export type HostSeedFile = {
  folderId: number;
  folder: string;
  filename: string;
  contentType: string;
  size: number;
  hostId: string;
  sha256: string;
  volumeId: number;
};
export type SeedFolder = { name: string; locked: boolean };
export type SeedFolderDraft = { name: string; locked: boolean; from?: string };

/** A starter file on the template. Copied onto the job as field_files bytes. */
export const SEED_FILE_MAX_BYTES = 16 * 1024 * 1024;

const GC: SeedCode = { code: "01-0000", description: "General conditions" };

/** Default cost codes per industry (CSI MasterFormat divisions, as job cost codes). */
export const DEFAULT_CODES: Record<string, SeedCode[]> = {
  General: [
    GC,
    { code: "02-4100", description: "Demolition" },
    { code: "03-3000", description: "Cast-in-place concrete" },
    { code: "06-1000", description: "Rough carpentry" },
    { code: "07-5000", description: "Membrane roofing" },
    { code: "08-1000", description: "Doors and frames" },
    { code: "09-2900", description: "Gypsum board" },
    { code: "09-9000", description: "Painting and coating" },
    { code: "31-0000", description: "Earthwork" },
  ],
  Electrical: [
    GC,
    { code: "26-0500", description: "Common work results for electrical" },
    { code: "26-0519", description: "Wire and cable" },
    { code: "26-0533", description: "Raceways and boxes" },
    { code: "26-2400", description: "Switchboards and panelboards" },
    { code: "26-2700", description: "Low-voltage distribution equipment" },
    { code: "26-5000", description: "Lighting" },
    { code: "28-3100", description: "Fire detection and alarm" },
  ],
  Mechanical: [
    GC,
    { code: "23-0500", description: "Common work results for HVAC" },
    { code: "23-0593", description: "Testing, adjusting and balancing" },
    { code: "23-0900", description: "Instrumentation and controls" },
    { code: "23-2100", description: "Hydronic piping" },
    { code: "23-3100", description: "Ductwork" },
    { code: "23-7000", description: "Central HVAC equipment" },
  ],
  HVAC: [
    GC,
    { code: "23-0500", description: "Common work results for HVAC" },
    { code: "23-0593", description: "Testing, adjusting and balancing" },
    { code: "23-3100", description: "Ductwork" },
    { code: "23-8100", description: "Decentralized unitary HVAC equipment" },
  ],
  Plumbing: [
    GC,
    { code: "22-0500", description: "Common work results for plumbing" },
    { code: "22-1100", description: "Facility water distribution" },
    { code: "22-1300", description: "Facility sanitary sewerage" },
    { code: "22-3000", description: "Plumbing equipment" },
    { code: "22-4000", description: "Plumbing fixtures" },
  ],
  "Fire Protection": [
    GC,
    { code: "21-0500", description: "Common work results for fire suppression" },
    { code: "21-1300", description: "Fire-suppression sprinkler systems" },
    { code: "21-3000", description: "Fire pumps" },
  ],
  "Low Voltage": [
    GC,
    { code: "27-1000", description: "Structured cabling" },
    { code: "28-1000", description: "Access control" },
    { code: "28-2000", description: "Video surveillance" },
  ],
  "Industrial Controls": [
    GC,
    { code: "40-9000", description: "Instrumentation and control for process systems" },
    { code: "40-9400", description: "Control panels" },
    { code: "26-0500", description: "Common work results for electrical" },
  ],
  "Civil / Site": [
    GC,
    { code: "31-1000", description: "Site clearing" },
    { code: "31-2000", description: "Earth moving" },
    { code: "32-1200", description: "Flexible paving" },
    { code: "33-1000", description: "Water utilities" },
    { code: "33-3000", description: "Sanitary sewerage utilities" },
  ],
  Concrete: [
    GC,
    { code: "03-1000", description: "Concrete forming" },
    { code: "03-2000", description: "Concrete reinforcing" },
    { code: "03-3000", description: "Cast-in-place concrete" },
    { code: "03-3500", description: "Concrete finishing" },
  ],
};

const JHA: SeedDoc = {
  folder: "Safety",
  filename: "job-hazard-analysis.txt",
  body: "Job hazard analysis\n\nTask:\nHazards:\nControls:\nPPE:\nReviewed by / date:\n",
};

/** Default starter documents per industry; folders not already on the job are added unlocked. */
export const DEFAULT_DOCS: Record<string, SeedDoc[]> = {
  General: [
    JHA,
    { folder: "Daily reports", filename: "daily-report-template.txt", body: "Daily report\n\nDate:\nWeather:\nCrew on site:\nWork completed:\nDeliveries:\nIssues / delays:\n" },
    { folder: "Closeout", filename: "closeout-checklist.txt", body: "Closeout checklist\n\n[ ] Punch list complete\n[ ] As-builts\n[ ] O&M manuals\n[ ] Warranties\n[ ] Final lien waivers\n" },
  ],
  Electrical: [
    JHA,
    { folder: "Panel schedules", filename: "panel-schedule-template.txt", body: "Panel:\nVoltage / phase:\nMain:\n\nCkt | Load | Breaker | Wire\n" },
    { folder: "Safety", filename: "lockout-tagout.txt", body: "Lockout/tagout record\n\nEquipment:\nEnergy source:\nLocked by / time:\nVerified dead by:\n" },
  ],
  Mechanical: [
    JHA,
    { folder: "Startup", filename: "startup-checklist.txt", body: "Equipment startup\n\nUnit:\nSerial:\n[ ] Rotation\n[ ] Amps\n[ ] Refrigerant charge\n[ ] Controls checkout\n" },
    { folder: "Balancing", filename: "tab-report-template.txt", body: "Testing, adjusting and balancing\n\nTerminal | Design CFM | Measured CFM\n" },
  ],
};

export function defaultCodes(industry: string): SeedCode[] {
  return DEFAULT_CODES[industry] ?? [GC];
}
export function defaultDocs(industry: string): SeedDoc[] {
  return DEFAULT_DOCS[industry] ?? [JHA];
}

const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,9}$/;

/** Every job's built-in TBD code (migration 0038) belongs to the Job screen: seeds never add, change or remove it. */
export const BUILT_IN_CODE = "TBD";
const isBuiltIn = (code: string) => code.trim().toLowerCase() === BUILT_IN_CODE.toLowerCase();

/** Parse "code description" lines into cost codes (blank lines skipped, duplicates refused). */
export function parseCodeLines(text: string): SeedCode[] {
  const out: SeedCode[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of String(text ?? "").split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const [code, ...rest] = line.split(/\s+/);
    if (!CODE_RE.test(code)) throw new SeedError(`Line ${i + 1}: "${code}" is not a cost code (letters, digits, . or -, up to 10).`);
    if (isBuiltIn(code)) throw new SeedError(`Line ${i + 1}: ${BUILT_IN_CODE} is built into every job; leave it off this list.`);
    if (seen.has(code.toLowerCase())) throw new SeedError(`Line ${i + 1}: ${code} is listed twice.`);
    seen.add(code.toLowerCase());
    out.push({ code, description: rest.join(" ").slice(0, 200) });
  }
  if (out.length > 300) throw new SeedError("Up to 300 cost codes per industry.");
  return out;
}

export async function seedTablesReady(q: Query): Promise<boolean> {
  const r = await q<{ t: string | null }>(`select to_regclass('industry_job_seeds')::text as t`);
  return !!r[0]?.t;
}

async function isCustom(q: Query, shopId: string, industry: string, kind: "codes" | "docs" | "folders"): Promise<boolean> {
  const r = await q(`select 1 from industry_seed_custom where shop_id = $1 and industry = $2 and kind = $3`, [shopId, industry, kind]);
  return !!r[0];
}

export type IndustrySeeds = {
  industry: string;
  codes: SeedCode[];
  docs: SeedDoc[];
  folders: SeedFolder[];
  customCodes: boolean;
  customDocs: boolean;
  customFolders: boolean;
};

function asBool(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1;
}

async function hasColumn(q: Query, table: string, column: string): Promise<boolean> {
  const rows = await q<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = $1 and column_name = $2`,
    [table, column],
  );
  return !!rows[0];
}

/** What a new job in this industry gets: the shop's own lists if it set them, else the defaults. */
export async function seedsFor(q: Query, shopId: string, industry: string): Promise<IndustrySeeds> {
  const customCodes = await isCustom(q, shopId, industry, "codes");
  const customDocs = await isCustom(q, shopId, industry, "docs");
  const codes = customCodes
    ? await q<SeedCode>(`select code, description from industry_cost_codes where shop_id = $1 and industry = $2 order by sort_order, code`, [shopId, industry])
    : defaultCodes(industry);
  const hostCols = await hasColumn(q, "industry_seed_docs", "host_id");
  const docSql = hostCols
    ? `select folder, filename, body,
              coalesce(content_type, 'text/plain') as content_type,
              coalesce(nullif(size, 0), char_length(body), 0) as size,
              host_id, sha256, volume_id
         from industry_seed_docs where shop_id = $1 and industry = $2 order by sort_order, folder, filename`
    : `select folder, filename, body from industry_seed_docs where shop_id = $1 and industry = $2 order by sort_order, folder, filename`;
  const docRows = customDocs
    ? await q<{
        folder: string;
        filename: string;
        body: string;
        content_type?: string | null;
        size?: number | string | null;
        host_id?: string | null;
        sha256?: string | null;
        volume_id?: number | null;
      }>(docSql, [shopId, industry])
    : [];
  const docs: SeedDoc[] = customDocs
    ? docRows.map((d) => ({
        folder: d.folder,
        filename: d.filename,
        body: d.body ?? "",
        contentType: d.content_type || "text/plain",
        size: Number(d.size ?? d.body?.length ?? 0) || 0,
        hostId: d.host_id || undefined,
        sha256: d.sha256 || undefined,
        volumeId: d.volume_id == null ? null : Number(d.volume_id),
      }))
    : defaultDocs(industry).map((d) => ({ ...d, contentType: "text/plain", size: d.body.length }));
  const customFolders = (await hasColumn(q, "industry_seed_folders", "name")) && (await isCustom(q, shopId, industry, "folders"));
  const folders = customFolders
    ? (await q<{ name: string; locked: boolean }>(
        `select name, locked from industry_seed_folders where shop_id = $1 and industry = $2 order by sort_order, id`,
        [shopId, industry],
      )).map((f) => ({ name: f.name, locked: asBool(f.locked) }))
    : [];
  return { industry, codes, docs, folders, customCodes, customDocs, customFolders };
}

/** The shop's saved folder template, or null when this industry still uses the built-in list. */
export async function foldersForShop(q: Query, shopId: string, industry: string): Promise<SeedFolder[] | null> {
  if (!(await seedTablesReady(q))) return null;
  if (!(await hasColumn(q, "industry_seed_folders", "name"))) return null;
  const seeds = await seedsFor(q, shopId, industry);
  return seeds.customFolders ? seeds.folders : null;
}

function cleanIndustry(industry: string): string {
  const s = String(industry ?? "").trim();
  if (!s || s.length > 200) throw new SeedError("Pick an industry.");
  return s;
}

export async function saveIndustryCodes(q: Query, shopId: string, industry: string, codes: SeedCode[]): Promise<number> {
  const ind = cleanIndustry(industry);
  for (const c of codes) {
    if (!CODE_RE.test(c.code)) throw new SeedError(`"${c.code}" is not a cost code.`);
    if (isBuiltIn(c.code)) throw new SeedError(`${BUILT_IN_CODE} is built into every job; leave it off this list.`);
  }
  await q(`delete from industry_cost_codes where shop_id = $1 and industry = $2`, [shopId, ind]);
  let n = 0;
  for (const c of codes) {
    n += 1;
    await q(`insert into industry_cost_codes (shop_id, industry, code, description, sort_order) values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [shopId, ind, c.code, String(c.description ?? "").slice(0, 200), n]);
  }
  await q(`insert into industry_seed_custom (shop_id, industry, kind) values ($1, $2, 'codes') on conflict do nothing`, [shopId, ind]);
  return n;
}

export async function saveIndustryDocs(q: Query, shopId: string, industry: string, docs: SeedDoc[]): Promise<number> {
  const ind = cleanIndustry(industry);
  const seen = new Set<string>();
  for (const d of docs) {
    if (!d.folder?.trim() || !d.filename?.trim()) throw new SeedError("Each document needs a folder and a file name.");
    if (/[\\/]/.test(d.filename)) throw new SeedError("A file name can't contain slashes.");
    if ((d.body ?? "").length > 20000) throw new SeedError("A seed document is up to 20,000 characters.");
    const k = `${d.folder.trim().toLowerCase()}/${d.filename.trim().toLowerCase()}`;
    if (seen.has(k)) throw new SeedError(`${d.folder}/${d.filename} is listed twice.`);
    seen.add(k);
  }
  if (docs.length > 50) throw new SeedError("Up to 50 seed documents per industry.");
  await q(`delete from industry_seed_docs where shop_id = $1 and industry = $2`, [shopId, ind]);
  let n = 0;
  for (const d of docs) {
    n += 1;
    await q(`insert into industry_seed_docs (shop_id, industry, folder, filename, body, sort_order) values ($1, $2, $3, $4, $5, $6)`,
      [shopId, ind, d.folder.trim().slice(0, 200), d.filename.trim().slice(0, 200), d.body ?? "", n]);
  }
  await q(`insert into industry_seed_custom (shop_id, industry, kind) values ($1, $2, 'docs') on conflict do nothing`, [shopId, ind]);
  return n;
}

/** Back to the built-in lists for this industry. */
export async function resetIndustry(q: Query, shopId: string, industry: string): Promise<void> {
  const ind = cleanIndustry(industry);
  await q(`delete from industry_cost_codes where shop_id = $1 and industry = $2`, [shopId, ind]);
  await q(`delete from industry_seed_docs where shop_id = $1 and industry = $2`, [shopId, ind]);
  if (await hasColumn(q, "industry_seed_folders", "name")) {
    await q(`delete from industry_seed_folders where shop_id = $1 and industry = $2`, [shopId, ind]);
  }
  await q(`delete from industry_seed_custom where shop_id = $1 and industry = $2`, [shopId, ind]);
}

export type SeedResult = { costCodes: number; documents: number; skipped?: "tables-not-ready" | "already-seeded" };

/**
 * Seed a newly opened job: cost codes into job_cost_codes, documents into the job's folders
 * (a missing folder is added, unlocked), and a record that locks the industry. Runs once per job.
 */
export async function seedJob(
  q: Query,
  input: {
    shopId: string;
    fieldJobId: number;
    industry: string;
    userId: string;
    /** Uploaded starter files. Text templates do not use this. */
    placeHostFile?: (file: HostSeedFile) => Promise<void>;
  },
): Promise<SeedResult> {
  if (!(await seedTablesReady(q))) return { costCodes: 0, documents: 0, skipped: "tables-not-ready" };
  const done = await q(`select 1 from industry_job_seeds where field_job_id = $1`, [input.fieldJobId]);
  if (done[0]) return { costCodes: 0, documents: 0, skipped: "already-seeded" };
  const seeds = await seedsFor(q, input.shopId, input.industry);
  let costCodes = 0;
  let n = 0;
  for (const c of seeds.codes) {
    if (isBuiltIn(c.code)) continue; // never duplicate or touch the job's TBD
    n += 1;
    const r = await q(
      `insert into job_cost_codes (field_job_id, code, description, sort_order, created_by) values ($1, $2, $3, $4, $5)
       on conflict do nothing returning id`,
      [input.fieldJobId, c.code, c.description, n, input.userId],
    );
    if (r[0]) costCodes += 1;
  }
  let documents = 0;
  const fileList = seeds.docs;
  for (const d of fileList) {
    let folder = (await q<{ id: number }>(`select id from field_folders where job_id = $1 and lower(name) = lower($2) and parent_id is null and deleted_at is null order by id limit 1`, [input.fieldJobId, d.folder]))[0]?.id;
    if (!folder) folder = (await q<{ id: number }>(`insert into field_folders (job_id, name, locked) values ($1, $2, false) returning id`, [input.fieldJobId, d.folder]))[0].id;
    const dupe = await q(`select 1 from field_files where folder_id = $1 and lower(filename) = lower($2) and deleted_at is null`, [folder, d.filename]);
    if (dupe[0]) continue;
    if (d.hostId) {
      if (!input.placeHostFile || !d.sha256 || !d.volumeId) throw new SeedError("Starter file is missing its files-host copy.");
      await input.placeHostFile({
        folderId: folder,
        folder: d.folder,
        filename: d.filename,
        contentType: d.contentType || "application/octet-stream",
        size: d.size || 0,
        hostId: d.hostId,
        sha256: d.sha256,
        volumeId: d.volumeId,
      });
    } else {
      const body = d.body ?? "";
      await q(`insert into field_files (job_id, folder_id, filename, body, size, created_by) values ($1, $2, $3, $4, $5, $6)`,
        [input.fieldJobId, folder, d.filename, body, body.length, input.userId]);
    }
    documents += 1;
  }
  await q(
    `insert into industry_job_seeds (field_job_id, shop_id, industry, cost_codes, documents) values ($1, $2, $3, $4, $5) on conflict do nothing`,
    [input.fieldJobId, input.shopId, input.industry, costCodes, documents],
  );
  return { costCodes, documents };
}

/** Is this job's industry locked (seeded at open)? */
export async function industryLocked(q: Query, fieldJobId: number): Promise<boolean> {
  if (!(await seedTablesReady(q))) return false;
  const r = await q<{ locked: boolean }>(`select locked from industry_job_seeds where field_job_id = $1`, [fieldJobId]);
  return !!r[0]?.locked;
}

const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,80}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,80}$/;

/** File name for a starter upload. Slashes and control characters are refused. */
export function starterFileName(filename: string): string {
  const name = String(filename ?? "").trim();
  if (!name || name.length > 200 || name === "." || name === "..") throw new SeedError("Each document needs a file name.");
  if (/[\\/\u0000-\u001f]/.test(name)) throw new SeedError("A file name can't contain slashes.");
  return name;
}

/** Content type for a starter upload. Blank becomes the same default a job upload uses. */
export function starterContentType(raw: string | null | undefined): string {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return "application/octet-stream";
  if (value.length > 120 || !CONTENT_TYPE_RE.test(value)) throw new SeedError("That file type is not allowed.");
  return value;
}

/** Copy the built-in text documents into the shop's rows so a later file does not wipe them. */
async function materializeDocs(q: Query, shopId: string, industry: string): Promise<void> {
  if (await isCustom(q, shopId, industry, "docs")) return;
  await saveIndustryDocs(q, shopId, industry, defaultDocs(industry));
}

export async function addIndustryFile(
  q: Query,
  shopId: string,
  industry: string,
  file: { folder: string; filename: string; contentType: string; size: number; hostId: string; sha256: string; volumeId: number },
): Promise<void> {
  const ind = cleanIndustry(industry);
  const folder = file.folder.trim().slice(0, 200);
  const filename = starterFileName(file.filename);
  if (!folder) throw new SeedError("Each document needs a folder and a file name.");
  if (/[\\/]/.test(folder)) throw new SeedError("A folder name can't contain slashes.");
  if (!file.size || file.size > SEED_FILE_MAX_BYTES) throw new SeedError("A starter file is up to 16 MB.");
  if (!file.hostId || !file.sha256 || !file.volumeId) throw new SeedError("Starter file is missing its files-host copy.");
  if (!(await hasColumn(q, "industry_seed_docs", "host_id"))) {
    throw new SeedError("Starter files are not set up on this deployment yet.");
  }
  await materializeDocs(q, shopId, ind);
  const dup = await q(
    `select 1 from industry_seed_docs where shop_id = $1 and industry = $2 and lower(folder) = lower($3) and lower(filename) = lower($4)`,
    [shopId, ind, folder, filename],
  );
  if (dup[0]) throw new SeedError(`${folder}/${filename} is already in the template.`);
  const count = await q<{ n: number | string }>(
    `select count(*)::int as n from industry_seed_docs where shop_id = $1 and industry = $2`,
    [shopId, ind],
  );
  if (Number(count[0]?.n ?? 0) >= 50) throw new SeedError("Up to 50 seed documents per industry.");
  const order = await q<{ n: number | string }>(
    `select coalesce(max(sort_order), 0)::int as n from industry_seed_docs where shop_id = $1 and industry = $2`,
    [shopId, ind],
  );
  const contentType = starterContentType(file.contentType);
  await q(
    `insert into industry_seed_docs (shop_id, industry, folder, filename, body, content_type, size, host_id, sha256, volume_id, sort_order)
     values ($1, $2, $3, $4, '', $5, $6, $7, $8, $9, $10)`,
    [shopId, ind, folder, filename, contentType, file.size, file.hostId, file.sha256, file.volumeId, Number(order[0]?.n ?? 0) + 1],
  );
}

export async function removeIndustryFile(q: Query, shopId: string, industry: string, folder: string, filename: string): Promise<void> {
  const ind = cleanIndustry(industry);
  const folderName = folder.trim();
  const fileName = filename.trim();
  if (!folderName || !fileName) throw new SeedError("Each document needs a folder and a file name.");
  if (!(await isCustom(q, shopId, ind, "docs"))) {
    const next = defaultDocs(ind).filter(
      (d) => !(d.folder.toLowerCase() === folderName.toLowerCase() && d.filename.toLowerCase() === fileName.toLowerCase()),
    );
    if (next.length === defaultDocs(ind).length) throw new SeedError("That file is not in the template.");
    await saveIndustryDocs(q, shopId, ind, next);
    return;
  }
  const gone = await q(
    `delete from industry_seed_docs where shop_id = $1 and industry = $2 and lower(folder) = lower($3) and lower(filename) = lower($4) returning id`,
    [shopId, ind, folderName, fileName],
  );
  if (!gone[0]) throw new SeedError("That file is not in the template.");
}

export async function saveIndustryFolders(q: Query, shopId: string, industry: string, folders: SeedFolderDraft[]): Promise<number> {
  const ind = cleanIndustry(industry);
  if (!(await hasColumn(q, "industry_seed_folders", "name"))) {
    throw new SeedError("Folder templates are not set up on this deployment yet.");
  }
  const cleaned: { name: string; locked: boolean; from?: string }[] = [];
  const seen = new Set<string>();
  for (const f of folders) {
    const name = String(f.name ?? "").trim().slice(0, 200);
    if (!name) throw new SeedError("A folder needs a name.");
    if (/[\\/]/.test(name)) throw new SeedError("A folder name can't contain slashes.");
    const key = name.toLowerCase();
    if (seen.has(key)) throw new SeedError(`${name} is listed twice.`);
    seen.add(key);
    const from = String(f.from ?? "").trim();
    cleaned.push({ name, locked: Boolean(f.locked), from: from && from.toLowerCase() !== key ? from : undefined });
  }
  if (cleaned.length > 40) throw new SeedError("Up to 40 folders per industry.");
  const names = cleaned.map((f) => f.name.toLowerCase());

  if (!(await isCustom(q, shopId, ind, "docs"))) {
    const renamed = defaultDocs(ind).map((d) => {
      const hit = cleaned.find((f) => f.from && f.from.toLowerCase() === d.folder.toLowerCase());
      return hit ? { ...d, folder: hit.name } : d;
    });
    const kept = renamed.filter((d) => names.includes(d.folder.toLowerCase()));
    const before = defaultDocs(ind).map((d) => `${d.folder}/${d.filename}`).join("|");
    const after = kept.map((d) => `${d.folder}/${d.filename}`).join("|");
    if (before !== after) await saveIndustryDocs(q, shopId, ind, kept);
  } else {
    for (const f of cleaned) {
      if (!f.from) continue;
      await q(
        `update industry_seed_docs set folder = $1 where shop_id = $2 and industry = $3 and lower(folder) = lower($4)`,
        [f.name, shopId, ind, f.from],
      );
    }
    await q(
      `delete from industry_seed_docs where shop_id = $1 and industry = $2 and not (lower(folder) = any($3::text[]))`,
      [shopId, ind, names],
    );
  }

  await q(`delete from industry_seed_folders where shop_id = $1 and industry = $2`, [shopId, ind]);
  let n = 0;
  for (const f of cleaned) {
    n += 1;
    await q(
      `insert into industry_seed_folders (shop_id, industry, name, locked, sort_order) values ($1, $2, $3, $4, $5)`,
      [shopId, ind, f.name, f.locked, n],
    );
  }
  await q(
    `insert into industry_seed_custom (shop_id, industry, kind) values ($1, $2, 'folders') on conflict do nothing`,
    [shopId, ind],
  );
  return n;
}

/** Who may change a shop's industry seeds: the owner, an admin, or a developer. */
export function canConfigureSeeds(me: { role: string; isOwner: boolean; isDeveloper: boolean }): boolean {
  return me.isOwner || me.isDeveloper || /\badmin\b/i.test(me.role ?? "");
}
