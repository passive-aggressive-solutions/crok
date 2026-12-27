import type { Query } from "./approvals-settings.ts";
import { localCalendarDay, formatDeviceDateTime } from "./clock-time.ts";
import {
  CHOICE_LABEL,
  CONTRACT_REVIEW_FOLDER,
  CONTRACT_REVIEW_PDF_NAME,
  REVIEW_ROWS,
  formatReviewHours,
  type ReviewAnswers,
  type ReviewSlot,
} from "./contract-review-core.ts";
import {
  loadProjectReview,
  relationMissing,
  reviewHeader,
  type ContractReviewForm,
  type ReviewHeader,
} from "./contract-review-store.ts";

/**
 * A completed contract review becomes a PDF on the estimate, then a file in the
 * job folder named by the shop. The bytes are written here. No outside service.
 */

const SLOT_LABEL: Record<ReviewSlot, string> = {
  sig1: "Signature 1",
  sig2: "Signature 2",
  external: "Parent company approval",
};

export type ContractReviewPdf = {
  companyName: string;
  manualLabel: string;
  documentLabel: string;
  approvedBy: string;
  revisionOn: string | null;
  proposalNumber: string;
  projectName: string;
  customerName: string;
  amount: number;
  createdAt: string;
  engInhouseHours: number;
  engOnsiteHours: number;
  shopHours: number;
  scopeText?: string;
  answers: ReviewAnswers;
  bidDue: string | null;
  engineeringOn: string | null;
  installOn: string | null;
  shopEstOn: string | null;
  creditOn: string | null;
  signatures: { slot: ReviewSlot; roleLabel: string; signedAt: string }[];
};

function money(n: number): string {
  const value = Number.isFinite(n) ? n : 0;
  const sign = value < 0 ? "-" : "";
  const [whole, frac] = Math.abs(value).toFixed(2).split(".");
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

function plain(value: string): string {
  return value.replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim();
}

function wrap(value: string, width = 90): string[] {
  const text = plain(value);
  if (!text) return [""];
  const out: string[] = [];
  let rest = text;
  while (rest.length > width) {
    let cut = rest.lastIndexOf(" ", width);
    if (cut < 24) cut = width;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

function stamp(iso: string): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  return formatDeviceDateTime(at);
}

export function contractReviewLines(doc: ContractReviewPdf): string[] {
  const company = plain(doc.companyName) || "Company name is not set.";
  const lines = [
    plain(doc.manualLabel) || "Forms",
    plain(doc.documentLabel) || "Contract Form",
    company,
    ...(doc.approvedBy.trim() ? [`Approved by ${plain(doc.approvedBy)}`] : []),
    ...(doc.revisionOn ? [`Revision date ${doc.revisionOn.slice(0, 10)}`] : []),
    `Project name ${plain(doc.projectName) || "-"}`,
    `Date ${stamp(doc.createdAt) || "-"}`,
    `Customer ${plain(doc.customerName) || "-"}`,
    `Contract ${money(doc.amount)}`,
    `Proposal ${plain(doc.proposalNumber) || "-"}`,
    `Scope of work: ${plain(doc.scopeText ?? "") || "New job"}`,
    `Engineering in-house hours ${formatReviewHours(doc.engInhouseHours)}`,
    `Engineering onsite hours ${formatReviewHours(doc.engOnsiteHours)}`,
    `Manufacturing hours ${formatReviewHours(doc.shopHours)}`,
  ];
  for (const row of REVIEW_ROWS) {
    const answer = doc.answers[row.key];
    const choice = answer?.choice ? CHOICE_LABEL[answer.choice] : "Not answered";
    lines.push(...wrap(`${row.label}: ${choice}`));
    if (answer?.comment.trim()) lines.push(...wrap(answer.comment));
  }
  if (doc.bidDue) lines.push(`Bid due date ${doc.bidDue.slice(0, 10)}`);
  if (doc.engineeringOn) lines.push(`Engineering date ${doc.engineeringOn.slice(0, 10)}`);
  if (doc.installOn) lines.push(`Install date ${doc.installOn.slice(0, 10)}`);
  if (doc.shopEstOn) lines.push(`Manufacturing estimated date ${doc.shopEstOn.slice(0, 10)}`);
  if (doc.creditOn) lines.push(`Credit approved date ${doc.creditOn.slice(0, 10)}`);
  if (!doc.signatures.length) lines.push("No signatures are required at this amount.");
  for (const row of doc.signatures) {
    const when = stamp(row.signedAt);
    lines.push(...wrap(`${SLOT_LABEL[row.slot]}: ${plain(row.roleLabel) || "Signed"}${when ? `, ${when}` : ""}`));
  }
  return lines;
}

function pdfEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** One local PDF. Text is Helvetica. The file names no outside service. */
export function contractReviewPdf(doc: ContractReviewPdf): Uint8Array {
  const lines = contractReviewLines(doc);
  const perPage = 42;
  const chunks: string[][] = [];
  for (let i = 0; i < lines.length; i += perPage) chunks.push(lines.slice(i, i + perPage));
  if (!chunks.length) chunks.push([""]);
  const objects: string[] = new Array(3 + chunks.length * 2);
  const pageIds: number[] = [];
  chunks.forEach((chunk, index) => {
    const contentId = 4 + index * 2;
    const pageId = contentId + 1;
    pageIds.push(pageId);
    const ops = ["BT", "/F1 10 Tf", "14 TL", "48 750 Td"];
    chunk.forEach((line, lineNo) => {
      if (lineNo) ops.push("T*");
      ops.push(`(${pdfEscape(line)}) Tj`);
    });
    ops.push("ET");
    const stream = `${ops.join("\n")}\n`;
    objects[contentId - 1] = `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`;
    objects[pageId - 1] = `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>\nendobj\n`;
  });
  objects[0] = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>\nendobj\n`;
  objects[2] = `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`;
  const header = "%PDF-1.4\n";
  let cursor = Buffer.byteLength(header, "latin1");
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(cursor);
    cursor += Buffer.byteLength(obj, "latin1");
  }
  const xrefAt = cursor;
  const width = 10;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) xref += `${String(offsets[i]).padStart(width, "0")} 00000 n \n`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(header + objects.join("") + xref + trailer, "latin1");
}

function fromForm(review: ContractReviewForm, header: ReviewHeader): ContractReviewPdf {
  return {
    companyName: header.companyName,
    manualLabel: header.manualLabel,
    documentLabel: header.documentLabel,
    approvedBy: header.approvedBy,
    revisionOn: header.revisionOn,
    proposalNumber: review.proposalNumber,
    projectName: review.projectName,
    customerName: review.customerName,
    amount: review.amount,
    createdAt: review.createdAt,
    engInhouseHours: review.engInhouseHours,
    engOnsiteHours: review.engOnsiteHours,
    shopHours: review.shopHours,
    scopeText: review.scopeText,
    answers: review.answers,
    bidDue: review.bidDue,
    engineeringOn: review.engineeringOn,
    installOn: review.installOn,
    shopEstOn: review.shopEstOn,
    creditOn: review.creditOn,
    signatures: review.signatures.map((row) => ({ slot: row.slot, roleLabel: row.roleLabel, signedAt: row.signedAt })),
  };
}

function unavailable(err: unknown): boolean {
  if (relationMissing(err)) return true;
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /column .* does not exist/i.test(message);
}

async function quiet<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (unavailable(err)) return fallback;
    throw err;
  }
}

/** Write or replace the estimate attachment when the review can be accepted. Drop it when the review is not complete. */
export async function storeContractReviewPdf(q: Query, shopId: string, projectId: number, userId: string): Promise<boolean> {
  return quiet(async () => {
    const review = await loadProjectReview(q, shopId, projectId, userId);
    if (!review?.gate.ok) {
      await q(`delete from attachments where project_id = $1 and filename = $2`, [projectId, CONTRACT_REVIEW_PDF_NAME]).catch(() => []);
      return false;
    }
    const header = await reviewHeader(q, shopId);
    const bytes = contractReviewPdf(fromForm(review, header));
    const owner = await q<{ user_id: string }>(`select user_id from projects where id = $1`, [projectId]);
    const user = owner[0]?.user_id || userId;
    const hex = Buffer.from(bytes).toString("hex");
    const existing = await q<{ id: number }>(
      `select id from attachments where project_id = $1 and filename = $2 order by id`,
      [projectId, CONTRACT_REVIEW_PDF_NAME],
    );
    if (existing[0]) {
      await q(
        `update attachments
            set user_id = $2, content_type = 'application/pdf', size = $3, is_text = false, data = decode($4, 'hex')
          where id = $1`,
        [existing[0].id, user, bytes.length, hex],
      );
      const extra = existing.slice(1).map((row) => row.id);
      if (extra.length) await q(`delete from attachments where id = any($1::int[])`, [extra]);
      return true;
    }
    await q(
      `insert into attachments (user_id, project_id, filename, content_type, size, is_text, data)
       values ($1, $2, $3, 'application/pdf', $4, false, decode($5, 'hex'))`,
      [user, projectId, CONTRACT_REVIEW_PDF_NAME, bytes.length, hex],
    );
    return true;
  }, false);
}

async function folderName(q: Query, shopId: string): Promise<string> {
  const rows = await q<{ shop_id: string; folder_name: string }>(
    `select shop_id, folder_name from contract_review_settings where shop_id = any($1::text[])`,
    [[shopId, "*"]],
  ).catch(() => [] as { shop_id: string; folder_name: string }[]);
  const row = rows.find((item) => item.shop_id === shopId) ?? rows.find((item) => item.shop_id === "*");
  const name = (row?.folder_name || CONTRACT_REVIEW_FOLDER).trim().slice(0, 80);
  return name || CONTRACT_REVIEW_FOLDER;
}

/** Copy the estimate PDF into the job folder. Creates that folder when the job does not have it yet. */
export async function fileContractReviewOnJob(
  q: Query,
  input: { shopId: string; estimateProjectId: number; fieldJobNumber: string; userId: string },
): Promise<void> {
  await quiet(async () => {
    await storeContractReviewPdf(q, input.shopId, input.estimateProjectId, input.userId);
    const files = await q<{ data: string }>(
      `select encode(data, 'hex') as data
         from attachments
        where project_id = $1 and filename = $2 and data is not null
        order by id desc limit 1`,
      [input.estimateProjectId, CONTRACT_REVIEW_PDF_NAME],
    );
    const hex = files[0]?.data;
    if (!hex) return;
    const jobs = await q<{ id: number }>(
      `select id from field_jobs
        where number = $1
          and coalesce(nullif(btrim(shop_id), ''), user_id) = $2
        order by id desc limit 1`,
      [input.fieldJobNumber, input.shopId],
    );
    const jobId = Number(jobs[0]?.id ?? 0);
    if (!jobId) return;
    const name = await folderName(q, input.shopId);
    const folders = await q<{ id: number }>(
      `select id from field_folders
        where job_id = $1 and lower(name) = lower($2) and parent_id is null and deleted_at is null
        order by id limit 1`,
      [jobId, name],
    );
    const folderId = folders[0]
      ? Number(folders[0].id)
      : Number((await q<{ id: number }>(
          `insert into field_folders (job_id, name, locked) values ($1, $2, true) returning id`,
          [jobId, name],
        ))[0]?.id ?? 0);
    if (!folderId) return;
    const size = hex.length / 2;
    const held = await q<{ id: number }>(
      `select id from field_files
        where job_id = $1 and folder_id = $2 and filename = $3 and deleted_at is null
        order by id limit 1`,
      [jobId, folderId, CONTRACT_REVIEW_PDF_NAME],
    );
    if (held[0]) {
      await q(
        `update field_files set size = $2, content_type = 'application/pdf', data = decode($3, 'hex'), created_by = $4 where id = $1`,
        [held[0].id, size, hex, input.userId],
      );
      return;
    }
    await q(
      `insert into field_files (job_id, folder_id, filename, body, size, content_type, data, created_by)
       values ($1, $2, $3, '', $4, 'application/pdf', decode($5, 'hex'), $6)`,
      [jobId, folderId, CONTRACT_REVIEW_PDF_NAME, size, hex, input.userId],
    );
  }, undefined);
}

/** Set the linked opportunity amount and close date, and leave a note. No linked opportunity is left as it is. */
export async function noteContractReviewInCrm(
  q: Query,
  input: { shopId: string; projectId: number; jobNumber: string; actorUserId: string },
  now = new Date(),
): Promise<void> {
  await quiet(async () => {
    const projects = await q<{ number: string; crm_account_id: string | null }>(
      `select number, crm_account_id::text as crm_account_id from projects where id = $1`,
      [input.projectId],
    );
    const project = projects[0];
    if (!project) return;
    const review = await loadProjectReview(q, input.shopId, input.projectId, input.actorUserId);
    if (!review) return;
    const accountId = (project.crm_account_id || "").trim();
    const matched = await q<{ id: string; account_id: string }>(
      `select id::text as id, account_id::text as account_id
         from crm_opportunities
        where shop_id = $1 and btrim(job_number) = $2
          and ($3 = '' or account_id::text = $3)
        order by updated_at desc
        limit 1`,
      [input.shopId, project.number, accountId],
    );
    const opp = matched[0]
      ?? (accountId
        ? (await q<{ id: string; account_id: string }>(
            `select id::text as id, account_id::text as account_id
               from crm_opportunities
              where shop_id = $1 and btrim(job_number) = $2
              order by updated_at desc
              limit 1`,
            [input.shopId, project.number],
          ))[0]
        : undefined);
    if (!opp) return;
    const closeDate = localCalendarDay(now);
    await q(
      `update crm_opportunities set amount = $3, close_date = $4, updated_at = now() where id = $1 and shop_id = $2`,
      [opp.id, input.shopId, review.amount, closeDate],
    );
    const body = `Contract review accepted for ${project.number}. Job ${input.jobNumber}. Amount ${money(review.amount)}. Close date ${closeDate}.`.slice(0, 4000);
    await q(
      `insert into crm_activities (shop_id, account_id, opportunity_id, kind, body, author_user_id, author_name)
       values ($1, $2, $3, 'note', $4, $5, '')`,
      [input.shopId, opp.account_id, opp.id, body, input.actorUserId],
    );
  }, undefined);
}
