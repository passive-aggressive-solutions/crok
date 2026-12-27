/**
 * Stage, commit, and undo an Outlook people import.
 * Rows are work contacts only. Home and other addresses never reach this module's writes.
 */
import type { Q } from "./auth/mfa-methods-core.ts";
import {
  outlookStoredFilename,
  parseOutlookContacts,
  workContactOnly,
  workLine,
  type OutlookSource,
  type WorkContact,
} from "./outlook-contacts.ts";
import { normalizeEmail } from "./shop.ts";

export type OutlookAction = "add" | "update" | "skip";

export type ExistingPerson = {
  id: number;
  name: string;
  email: string;
  userId: string | null;
  phone: string;
  title: string;
  department: string;
  street: string;
  city: string;
  state: string;
  postal: string;
  country: string;
};

export type PlannedRow = {
  rowNo: number;
  contact: WorkContact;
  action: OutlookAction;
  matchId: number | null;
  note: string;
  locked: boolean;
};

const FILL = ["phone", "title", "department", "street", "city", "state", "postal", "country"] as const;
type FillKey = (typeof FILL)[number];

export function canImportOutlookPeople(me: { isOwner: boolean; role: string }): boolean {
  const role = me.role.trim().toLowerCase();
  return me.isOwner || role === "owner" || role === "admin";
}

function blankWork(): Pick<ExistingPerson, FillKey> {
  return { phone: "", title: "", department: "", street: "", city: "", state: "", postal: "", country: "" };
}

export function workPatch(
  current: Pick<ExistingPerson, FillKey>,
  incoming: WorkContact,
  overwrite: boolean,
): Pick<ExistingPerson, FillKey> | null {
  const next = { ...blankWork(), ...current };
  let changed = false;
  for (const key of FILL) {
    const inc = incoming[key].trim();
    if (!inc) continue;
    const cur = String(current[key] ?? "").trim();
    if (cur === inc) continue;
    if (!cur || overwrite) {
      next[key] = inc;
      changed = true;
    }
  }
  return changed ? next : null;
}

export function planOutlookImport(existing: readonly ExistingPerson[], contacts: readonly WorkContact[], overwrite: boolean): PlannedRow[] {
  const people = existing.map((person) => ({
    ...person,
    name: person.name.trim(),
    email: normalizeEmail(person.email),
  }));
  const seenEmail = new Set<string>();
  const seenName = new Set<string>();
  const rows: PlannedRow[] = [];
  let rowNo = 0;
  for (const raw of contacts) {
    rowNo += 1;
    const contact = workContactOnly(raw);
    const email = contact.email;
    const name = contact.name.trim();
    if (!email && !name) {
      rows.push({ rowNo, contact, action: "skip", matchId: null, note: "No name or email", locked: true });
      continue;
    }
    if (email && seenEmail.has(email)) {
      rows.push({ rowNo, contact, action: "skip", matchId: null, note: "Duplicate in this file", locked: true });
      continue;
    }
    if (!email && name && seenName.has(name)) {
      rows.push({ rowNo, contact, action: "skip", matchId: null, note: "Duplicate in this file", locked: true });
      continue;
    }
    if (email) seenEmail.add(email);
    if (name) seenName.add(name);
    let match = email ? people.find((person) => person.email === email) : undefined;
    if (!match && name) {
      const named = people.filter((person) => person.name === name);
      const compatible = named.filter((person) => !email || !person.email || person.email === email);
      if (compatible.length === 1) match = compatible[0];
    }
    if (!match) {
      rows.push({ rowNo, contact, action: "add", matchId: null, note: "New", locked: false });
      continue;
    }
    const patch = workPatch(match, contact, overwrite);
    if (!patch) {
      rows.push({ rowNo, contact, action: "skip", matchId: match.id, note: "Already on the shop", locked: false });
      continue;
    }
    rows.push({
      rowNo,
      contact,
      action: "update",
      matchId: match.id,
      note: overwrite ? "Overwrite phone, title, department, and work address" : "Fills blank phone, title, department, and work address",
      locked: false,
    });
  }
  return rows;
}

export type PreviewRow = {
  rowNo: number;
  name: string;
  email: string;
  phone: string;
  title: string;
  department: string;
  company: string;
  work: string;
  action: OutlookAction;
  note: string;
  locked: boolean;
  matched: boolean;
};

export function previewFromPlan(rows: readonly PlannedRow[]): PreviewRow[] {
  return rows.map((row) => ({
    rowNo: row.rowNo,
    name: row.contact.name,
    email: row.contact.email,
    phone: row.contact.phone,
    title: row.contact.title,
    department: row.contact.department,
    company: row.contact.company,
    work: workLine(row.contact),
    action: row.action,
    note: row.note,
    locked: row.locked,
    matched: row.matchId != null,
  }));
}

function priorOf(person: ExistingPerson | undefined): Record<string, string> {
  if (!person) return {};
  return {
    phone: person.phone,
    title: person.title,
    department: person.department,
    street: person.street,
    city: person.city,
    state: person.state,
    postal: person.postal,
    country: person.country,
  };
}

async function loadPeople(q: Q, shopId: string): Promise<ExistingPerson[]> {
  const rows = await q<ExistingPerson & { user_id: string | null }>(
    `select e.id, e.name, e.email, e.user_id,
            coalesce(r.phone, '') as phone,
            coalesce(r.title, '') as title,
            coalesce(r.department, '') as department,
            coalesce(r.address, '') as street,
            coalesce(r.city, '') as city,
            coalesce(r.state, '') as state,
            coalesce(r.postal, '') as postal,
            coalesce(r.country, '') as country
       from employees e
       left join employee_records r on r.employee_id = e.id
      where e.shop_id = $1`,
    [shopId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: String(row.name ?? ""),
    email: String(row.email ?? ""),
    userId: row.user_id == null || row.user_id === "" ? null : String(row.user_id),
    phone: String(row.phone ?? ""),
    title: String(row.title ?? ""),
    department: String(row.department ?? ""),
    street: String(row.street ?? ""),
    city: String(row.city ?? ""),
    state: String(row.state ?? ""),
    postal: String(row.postal ?? ""),
    country: String(row.country ?? ""),
  }));
}

async function logRow(q: Q, shopId: string, batchId: number | null, actorId: string, action: string, detail: string) {
  await q(
    `insert into people_import_log (shop_id, batch_id, actor_id, action, detail)
     values ($1, $2, $3, $4, $5)`,
    [shopId, batchId, actorId, action.slice(0, 40), detail.slice(0, 200)],
  );
}

export async function stageOutlookBatch(
  q: Q,
  shopId: string,
  actorId: string,
  text: string,
): Promise<{ batchId: number; source: OutlookSource; rows: PreviewRow[] }> {
  const parsed = parseOutlookContacts(text);
  if (!parsed.people.length) throw new Error("No people in that file.");
  const existing = await loadPeople(q, shopId);
  const plan = planOutlookImport(existing, parsed.people, false);
  await q(
    `delete from people_import_batches where shop_id = $1 and status = 'staged'`,
    [shopId],
  );
  const inserted = await q<{ id: number }>(
    `insert into people_import_batches (shop_id, filename, source, status, overwrite, row_count, created_by)
     values ($1, $2, $3, 'staged', false, $4, $5)
     returning id`,
    [shopId, outlookStoredFilename(parsed.source), parsed.source, plan.length, actorId],
  );
  const batchId = Number(inserted[0]?.id);
  for (const row of plan) {
    const contact = row.contact;
    await q(
      `insert into people_import_rows (
         batch_id, shop_id, row_no, name, email, phone, title, department, company,
         work_street, work_city, work_state, work_postal, work_country,
         action, match_employee_id, note
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        batchId,
        shopId,
        row.rowNo,
        contact.name,
        contact.email,
        contact.phone,
        contact.title,
        contact.department,
        contact.company,
        contact.street,
        contact.city,
        contact.state,
        contact.postal,
        contact.country,
        row.action,
        row.matchId,
        row.note,
      ],
    );
  }
  await logRow(q, shopId, batchId, actorId, "stage", `rows ${plan.length} source ${parsed.source}`);
  return { batchId, source: parsed.source, rows: previewFromPlan(plan) };
}

async function readBatch(q: Q, shopId: string, batchId: number) {
  const rows = await q<{ id: number; status: string; source: string }>(
    `select id, status, source from people_import_batches where id = $1 and shop_id = $2`,
    [batchId, shopId],
  );
  return rows[0] ?? null;
}

function contactFrom(row: Record<string, unknown>): WorkContact {
  return workContactOnly({
    name: String(row.name ?? ""),
    email: String(row.email ?? ""),
    phone: String(row.phone ?? ""),
    title: String(row.title ?? ""),
    department: String(row.department ?? ""),
    company: String(row.company ?? ""),
    street: String(row.work_street ?? ""),
    city: String(row.work_city ?? ""),
    state: String(row.work_state ?? ""),
    postal: String(row.work_postal ?? ""),
    country: String(row.work_country ?? ""),
  });
}

export function resolveAction(planned: OutlookAction, wanted: OutlookAction | undefined, matchId: number | null, locked: boolean): OutlookAction {
  if (locked) return "skip";
  const choice = wanted ?? planned;
  if (choice === "skip") return "skip";
  if (choice === "add" && matchId != null) return "update";
  if (choice === "update" && matchId == null) return "add";
  return choice;
}

async function userForEmail(q: Q, shopId: string, email: string): Promise<string | null> {
  if (!email.includes("@")) return null;
  const table = await q<{ t: string | null }>(`select to_regclass('public."user"')::text as t`);
  if (!table[0]?.t) return null;
  const rows = await q<{ id: string }>(
    `select u.id
       from "user" u
      where lower(u.email) = $1
        and not exists (
          select 1 from employees e where e.shop_id = $2 and e.user_id = u.id
        )
      limit 1`,
    [email, shopId],
  );
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function writeRecord(q: Q, employeeId: number, fields: Pick<ExistingPerson, FillKey>) {
  await q(
    `insert into employee_records (employee_id, phone, title, department, address, city, state, postal, country)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (employee_id) do update set
       phone = excluded.phone,
       title = excluded.title,
       department = excluded.department,
       address = excluded.address,
       city = excluded.city,
       state = excluded.state,
       postal = excluded.postal,
       country = excluded.country`,
    [employeeId, fields.phone, fields.title, fields.department, fields.street, fields.city, fields.state, fields.postal, fields.country],
  );
}

export async function commitOutlookBatch(
  q: Q,
  shopId: string,
  actorId: string,
  batchId: number,
  overwrite: boolean,
  choices: readonly { rowNo: number; action: OutlookAction }[],
): Promise<{ added: number; updated: number; skipped: number }> {
  const batch = await readBatch(q, shopId, batchId);
  if (!batch) throw new Error("That import is not on this shop.");
  if (batch.status !== "staged") throw new Error("That import is no longer waiting.");
  const stored = await q<Record<string, unknown>>(
    `select * from people_import_rows where batch_id = $1 and shop_id = $2 order by row_no`,
    [batchId, shopId],
  );
  const existing = await loadPeople(q, shopId);
  const contacts = stored.map(contactFrom);
  const plan = planOutlookImport(existing, contacts, overwrite);
  const wanted = new Map(choices.map((choice) => [choice.rowNo, choice.action]));
  const byId = new Map(existing.map((person) => [person.id, person]));
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const row of plan) {
    const storedRow = stored[row.rowNo - 1];
    const locked = row.note === "Duplicate in this file" || row.note === "No name or email";
    const action = resolveAction(row.action, wanted.get(row.rowNo), row.matchId, locked);
    if (action === "skip" || !storedRow) {
      skipped += 1;
      await q(`update people_import_rows set action = 'skip', entity_id = '' where batch_id = $1 and shop_id = $2 and row_no = $3`, [
        batchId,
        shopId,
        row.rowNo,
      ]);
      continue;
    }
    if (action === "add") {
      const userId = await userForEmail(q, shopId, row.contact.email);
      const created = await q<{ id: number }>(
        `insert into employees (shop_id, user_id, name, email, role, active)
         values ($1, $2, $3, $4, 'viewer', true)
         returning id`,
        [shopId, userId, row.contact.name || row.contact.email, row.contact.email],
      );
      const id = Number(created[0]?.id);
      await writeRecord(q, id, {
        phone: row.contact.phone,
        title: row.contact.title,
        department: row.contact.department,
        street: row.contact.street,
        city: row.contact.city,
        state: row.contact.state,
        postal: row.contact.postal,
        country: row.contact.country,
      });
      await q(
        `update people_import_rows set action = 'add', entity_id = $4, match_employee_id = $5, prior = '{}'::jsonb
          where batch_id = $1 and shop_id = $2 and row_no = $3`,
        [batchId, shopId, row.rowNo, String(id), id],
      );
      added += 1;
      continue;
    }
    const match = row.matchId == null ? undefined : byId.get(row.matchId);
    if (!match) {
      skipped += 1;
      continue;
    }
    const patch = workPatch(match, row.contact, overwrite);
    if (!patch) {
      skipped += 1;
      await q(`update people_import_rows set action = 'skip' where batch_id = $1 and shop_id = $2 and row_no = $3`, [batchId, shopId, row.rowNo]);
      continue;
    }
    await writeRecord(q, match.id, patch);
    await q(
      `update people_import_rows set action = 'update', entity_id = $4, match_employee_id = $5, prior = $6::jsonb
        where batch_id = $1 and shop_id = $2 and row_no = $3`,
      [batchId, shopId, row.rowNo, String(match.id), match.id, JSON.stringify(priorOf(match))],
    );
    match.phone = patch.phone;
    match.title = patch.title;
    match.department = patch.department;
    match.street = patch.street;
    match.city = patch.city;
    match.state = patch.state;
    match.postal = patch.postal;
    match.country = patch.country;
    updated += 1;
  }
  await q(
    `update people_import_batches
        set status = 'committed', overwrite = $3, added_count = $4, updated_count = $5, skipped_count = $6, committed_at = now()
      where id = $1 and shop_id = $2`,
    [batchId, shopId, overwrite, added, updated, skipped],
  );
  await logRow(q, shopId, batchId, actorId, "commit", `added ${added} updated ${updated} skipped ${skipped}`);
  return { added, updated, skipped };
}

async function hasTable(q: Q, name: string): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass($1)::text as t`, [`public.${name}`]);
  return Boolean(rows[0]?.t);
}

async function savepoint(q: Q, name: string, fn: () => Promise<void>): Promise<boolean> {
  await q(`savepoint ${name}`);
  try {
    await fn();
    await q(`release savepoint ${name}`);
    return true;
  } catch {
    await q(`rollback to savepoint ${name}`);
    return false;
  }
}

export async function undoOutlookBatch(q: Q, shopId: string, actorId: string, batchId: number): Promise<{ removed: number; restored: number; kept: number }> {
  const batch = await readBatch(q, shopId, batchId);
  if (!batch) throw new Error("That import is not on this shop.");
  if (batch.status !== "committed") throw new Error("That import is not committed.");
  const rows = await q<{ action: string; entity_id: string; prior: Record<string, string> | string }>(
    `select action, entity_id, prior from people_import_rows where batch_id = $1 and shop_id = $2 order by row_no desc`,
    [batchId, shopId],
  );
  let removed = 0;
  let restored = 0;
  let kept = 0;
  const hasAccess = await hasTable(q, "employee_access");
  const hasGroups = await hasTable(q, "employee_groups");
  for (const row of rows) {
    const id = Number(row.entity_id);
    if (!Number.isFinite(id) || id <= 0) continue;
    if (row.action === "add") {
      const ok = await savepoint(q, "person_undo", async () => {
        if (hasAccess) await q(`delete from employee_access where employee_id = $1`, [id]);
        if (hasGroups) await q(`delete from employee_groups where employee_id = $1`, [id]);
        await q(`delete from employee_records where employee_id = $1`, [id]);
        const gone = await q<{ id: number }>(`delete from employees where id = $1 and shop_id = $2 returning id`, [id, shopId]);
        if (!gone.length) throw new Error("kept");
      });
      if (ok) removed += 1;
      else kept += 1;
      continue;
    }
    if (row.action !== "update") continue;
    const prior = typeof row.prior === "string" ? (JSON.parse(row.prior) as Record<string, string>) : row.prior ?? {};
    const fields = {
      phone: String(prior.phone ?? ""),
      title: String(prior.title ?? ""),
      department: String(prior.department ?? ""),
      street: String(prior.street ?? ""),
      city: String(prior.city ?? ""),
      state: String(prior.state ?? ""),
      postal: String(prior.postal ?? ""),
      country: String(prior.country ?? ""),
    };
    await writeRecord(q, id, fields);
    restored += 1;
  }
  await q(
    `update people_import_batches set status = 'undone', undone_at = now() where id = $1 and shop_id = $2`,
    [batchId, shopId],
  );
  await logRow(q, shopId, batchId, actorId, "undo", `removed ${removed} restored ${restored} kept ${kept}`);
  return { removed, restored, kept };
}

export async function latestOutlookBatch(q: Q, shopId: string): Promise<{ id: number; added: number; updated: number; skipped: number } | null> {
  const rows = await q<{ id: number; added_count: number; updated_count: number; skipped_count: number }>(
    `select id, added_count, updated_count, skipped_count
       from people_import_batches
      where shop_id = $1 and status = 'committed'
      order by committed_at desc, id desc
      limit 1`,
    [shopId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    added: Number(row.added_count) || 0,
    updated: Number(row.updated_count) || 0,
    skipped: Number(row.skipped_count) || 0,
  };
}
