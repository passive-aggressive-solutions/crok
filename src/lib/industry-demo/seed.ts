/**
 * Write one industry demo into a shop. Every statement is an insert of the
 * in-memory definition. This file does not read a company table.
 */
import {
  assertDemoSeedWrite,
  lineDirect,
  markedUp,
  type IndustryDemo,
  type Q,
} from "./core.ts";

const ACCESS: Record<string, [string, string][]> = {
  owner: [
    ["estimate", "admin"],
    ["job", "admin"],
    ["time", "admin"],
    ["expense", "admin"],
    ["material", "admin"],
    ["labor", "admin"],
    ["report", "view"],
  ],
  chief_estimator: [
    ["estimate", "admin"],
    ["job", "view"],
    ["time", "view"],
  ],
  estimator: [
    ["estimate", "edit"],
    ["job", "view"],
  ],
  project_manager: [
    ["estimate", "view"],
    ["job", "edit"],
    ["time", "edit"],
    ["material", "view"],
  ],
  field_tech: [
    ["job", "view"],
    ["time", "edit"],
  ],
};

async function write<T>(q: Q, sql: string, params: unknown[]): Promise<T[]> {
  assertDemoSeedWrite(sql);
  return q<T>(sql, params);
}

function money(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export async function applyIndustryDemo(
  q: Q,
  demo: IndustryDemo,
  owner: { userId: string; name: string; email: string },
  shopId: string,
): Promise<void> {
  const offices = new Map<string, number>();
  for (const [i, office] of demo.offices.entries()) {
    const rows = await write<{ id: number }>(
      q,
      `insert into office_locations
        (shop_id, name, code, address_line1, city, region, postal_code, country, phone, is_main, sort_order, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, 'US', $8, $9, $10, $11)
       returning id`,
      [shopId, office.name, office.code, office.address, office.city, office.region, office.postal, office.phone, office.main, i, owner.userId],
    );
    offices.set(office.code, rows[0]!.id);
  }
  const mainOffice = [...demo.offices].find((office) => office.main) ?? demo.offices[0];
  const mainOfficeId = offices.get(mainOffice?.code ?? "") ?? null;

  const people = demo.people.map((person) =>
    person.key === "prospect" ? { ...person, name: owner.name, email: owner.email } : person,
  );
  for (const person of people) {
    const rows = await write<{ id: number }>(
      q,
      `insert into employees (shop_id, user_id, name, email, role, active, home_office_id, is_manager)
       values ($1, $2, $3, $4, $5, true, $6, $7)
       returning id`,
      [
        shopId,
        person.key === "prospect" ? owner.userId : null,
        person.name,
        person.email,
        person.role,
        offices.get(person.office) ?? offices.get(mainOffice?.code ?? "") ?? null,
        person.manager,
      ],
    );
    const id = rows[0]!.id;
    for (const [moduleId, access] of ACCESS[person.role] ?? ACCESS.estimator!) {
      await write(q, `insert into employee_access (employee_id, module_id, access) values ($1, $2, $3)`, [id, moduleId, access]);
    }
  }

  await write(
    q,
    `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct, tax_exempt, print_valid_days)
     values ($1, $2, $3, $4, false, 30)`,
    [shopId, demo.markup.overhead, demo.markup.profit, demo.markup.tax],
  );
  await write(
    q,
    `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, updated_by)
     values ($1, true, true, true, true, $2)`,
    [shopId, owner.userId],
  );
  await write(
    q,
    `insert into terms_docs (user_id, title, body, is_default) values ($1, $2, $3, true)`,
    [shopId, demo.termsTitle, demo.termsBody],
  );
  await write(
    q,
    `insert into field_industries (user_id, name, locked, sort_order) values ($1, $2, false, 0)`,
    [owner.userId, demo.fieldIndustry],
  );
  for (const [i, code] of demo.costCodes.entries()) {
    await write(
      q,
      `insert into industry_cost_codes (shop_id, industry, code, description, sort_order) values ($1, $2, $3, $4, $5)`,
      [shopId, demo.fieldIndustry, code.code, code.description, i],
    );
  }
  await write(
    q,
    `insert into industry_seed_custom (shop_id, industry, kind) values ($1, $2, 'codes')`,
    [shopId, demo.fieldIndustry],
  );

  const clients = new Map<string, string>();
  for (const client of demo.clients) {
    const rows = await write<{ id: string }>(
      q,
      `insert into crm_accounts (shop_id, name, kind, industry, phone, address, notes, is_demo, created_by)
       values ($1, $2, $3, $4, $5, $6, '', false, $7)
       returning id`,
      [shopId, client.name, client.kind, demo.fieldIndustry, client.phone, client.address, owner.userId],
    );
    clients.set(client.key, rows[0]!.id);
  }

  const parts = new Map<string, { id: number; unitCost: number }>();
  for (const part of demo.parts) {
    const rows = await write<{ id: number }>(
      q,
      `insert into parts
        (user_id, part_number, description, section, unit, unit_cost, part_type, uom, list_price, active, is_assembly, office_id)
       values ($1, $2, $3, 'Material', $4, $5, $6, $4, $7, true, false, $8)
       returning id`,
      [shopId, part.partNumber, part.description, part.uom, part.unitCost, part.partType, part.listPrice, mainOfficeId],
    );
    parts.set(part.partNumber, { id: rows[0]!.id, unitCost: part.unitCost });
  }
  for (const assembly of demo.assemblies) {
    const cost = money(
      assembly.members.reduce((n, member) => n + (parts.get(member.partNumber)?.unitCost ?? 0) * member.qty, 0),
    );
    const rows = await write<{ id: number }>(
      q,
      `insert into parts
        (user_id, part_number, description, section, unit, unit_cost, part_type, uom, list_price, active, is_assembly, is_locked, office_id)
       values ($1, $2, $3, 'Material', 'ea', $4, 'Assembly', 'ea', $5, true, true, true, $6)
       returning id`,
      [shopId, assembly.partNumber, assembly.description, cost, money(cost * 1.2), mainOfficeId],
    );
    const id = rows[0]!.id;
    parts.set(assembly.partNumber, { id, unitCost: cost });
    for (const member of assembly.members) {
      const component = parts.get(member.partNumber);
      if (!component) throw new Error(`Assembly ${assembly.partNumber} names an unknown part.`);
      await write(
        q,
        `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, $4)`,
        [shopId, id, component.id, member.qty],
      );
    }
  }

  for (const [i, tab] of demo.tabs.entries()) {
    await write(
      q,
      `insert into tab_items (user_id, section, code, name, uom, unit_cost, sort_order, active)
       values ($1, $2, $3, $4, $5, $6, $7, true)`,
      [shopId, tab.section, tab.code, tab.name, tab.uom, tab.unitCost, i],
    );
  }

  const codeRow = await write<{ id: number }>(
    q,
    `insert into time_codes (code, name, sort_order) values (910, 'Controls field', 910)
     on conflict (code) do update set name = excluded.name
     returning id`,
    [],
  );
  const timeCodeId = codeRow[0]!.id;

  const jobs = new Map<string, number>();
  const jobCodes = new Map<string, Map<string, number>>();
  for (const estimate of demo.estimates) {
    const client = demo.clients.find((row) => row.key === estimate.clientKey);
    if (!client) throw new Error(`Estimate ${estimate.number} names an unknown client.`);
    const direct = lineDirect(estimate.lines);
    const baseline = markedUp(direct, demo.markup);
    const bid = estimate.stage === "draft" ? "draft" : estimate.stage === "accepted" ? "accepted" : "published";
    const project = await write<{ id: number }>(
      q,
      `insert into projects
        (user_id, year, seq, number, name, client, description, overhead_pct, profit_pct, tax_pct,
         status, bid_state, created_by, crm_account_id, pm_owner, created_at)
       values ($1, 2026, $2, $3, $4, $5, $6, $7, $8, $9, 'estimate', 'draft', $10, $11, $12, $13)
       returning id`,
      [
        shopId,
        estimate.seq,
        estimate.number,
        estimate.name,
        client.name,
        estimate.description,
        demo.markup.overhead,
        demo.markup.profit,
        demo.markup.tax,
        "demo-staff-helen",
        clients.get(client.key) ?? null,
        "Owen Briggs",
        estimate.stage === "draft" ? "2026-10-28T15:00:00Z" : "2026-09-14T15:00:00Z",
      ],
    );
    const projectId = project[0]!.id;
    const sectionIds = new Map<string, number>();
    let sort = 0;
    for (const line of estimate.lines) {
      let sectionId = sectionIds.get(line.section);
      if (!sectionId) {
        const section = await write<{ id: number }>(
          q,
          `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
           values ($1, $2, $3, $4, $5) returning id`,
          [shopId, projectId, line.section, sectionIds.size, sectionIds.size === 0],
        );
        sectionId = section[0]!.id;
        sectionIds.set(line.section, sectionId);
      }
      await write(
        q,
        `insert into line_items
          (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [shopId, projectId, line.section, line.partNumber, line.description, line.qty, line.unit, line.unitCost, sort, sectionId],
      );
      sort += 1;
    }
    let revisionId: number | null = null;
    if (estimate.stage !== "draft") {
      const revision = await write<{ id: number }>(
        q,
        `insert into estimate_revisions (user_id, project_id, rev, status, notes, baseline, published_by, published_at)
         values ($1, $2, 1, 'published', $3, $4, 'demo-staff-helen', '2026-09-16T15:00:00Z')
         returning id`,
        [shopId, projectId, estimate.description, baseline],
      );
      revisionId = revision[0]!.id;
    }
    if (estimate.stage === "accepted" && baseline >= 25000 && revisionId) {
      await write(
        q,
        `insert into estimate_signoffs
          (revision_id, project_id, status, amount, band_from, decided_by, decided_at, reason)
         values ($1, $2, 'approved', $3, 25000, 'demo-staff-owen', '2026-09-18T15:00:00Z', 'Accepted for the job')`,
        [revisionId, projectId, baseline],
      );
    }
    if (bid !== "draft") {
      await write(q, `update projects set bid_state = $2 where id = $1`, [projectId, bid]);
    }
    if (!estimate.jobNumber) continue;
    const jobProject = await write<{ id: number }>(
      q,
      `insert into projects
        (user_id, year, seq, number, name, client, description, overhead_pct, profit_pct, tax_pct,
         status, bid_state, created_by, source_estimate_id, estimate_number, crm_account_id, pm_owner, created_at)
       values ($1, 2026, $2, $3, $4, $5, $6, $7, $8, $9, 'active', 'draft', $10, $11, $12, $13, 'Owen Briggs', '2026-09-20T15:00:00Z')
       returning id`,
      [
        shopId,
        estimate.seq + 5000,
        estimate.jobNumber,
        estimate.jobName ?? estimate.name,
        client.name,
        estimate.description,
        demo.markup.overhead,
        demo.markup.profit,
        demo.markup.tax,
        owner.userId,
        projectId,
        estimate.number,
        clients.get(client.key) ?? null,
      ],
    );
    const field = await write<{ id: number }>(
      q,
      `insert into field_jobs
        (user_id, shop_id, number, name, client, industry, source_ref, source_rev, source_project_id, year, office_id, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, 1, $8, 2026, $9, '2026-09-20T15:00:00Z')
       returning id`,
      [
        owner.userId,
        shopId,
        estimate.jobNumber,
        estimate.jobName ?? estimate.name,
        client.name,
        demo.fieldIndustry,
        estimate.number,
        jobProject[0]!.id,
        offices.get("LEX") ?? offices.get(mainOffice?.code ?? "") ?? null,
      ],
    );
    const fieldId = field[0]!.id;
    jobs.set(estimate.jobNumber, fieldId);
    for (const folder of ["Drawings", "Panel", "Startup"]) {
      await write(q, `insert into field_folders (job_id, name, locked) values ($1, $2, false)`, [fieldId, folder]);
    }
    const costIds = new Map<string, number>();
    for (const [i, code] of demo.costCodes.entries()) {
      const row = await write<{ id: number }>(
        q,
        `insert into job_cost_codes (field_job_id, code, description, sort_order, created_by) values ($1, $2, $3, $4, $5) returning id`,
        [fieldId, code.code, code.description, i, owner.userId],
      );
      costIds.set(code.code, row[0]!.id);
    }
    jobCodes.set(estimate.jobNumber, costIds);
    let lineNo = 1;
    for (const line of estimate.lines) {
      await write(
        q,
        `insert into job_estimate_lines
          (field_job_id, line_no, section, part_number, description, qty, unit, unit_cost, source_project_id, source_rev)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1)`,
        [fieldId, lineNo, line.section, line.partNumber, line.description, line.qty, line.unit, line.unitCost, projectId],
      );
      lineNo += 1;
    }
  }

  for (const entry of demo.time) {
    const fieldId = jobs.get(entry.jobNumber);
    if (!fieldId) throw new Error(`Time names an unknown job ${entry.jobNumber}.`);
    await write(
      q,
      `insert into time_segments (user_id, work_date, hours, pay, charge, field_job_id, code_id, note)
       values ($1, $2, $3, 'regular', 'job', $4, $5, $6)`,
      [owner.userId, entry.workDate, entry.hours, fieldId, timeCodeId, entry.note],
    );
  }

  for (const purchase of demo.purchases) {
    const fieldId = jobs.get(purchase.jobNumber);
    if (!fieldId) throw new Error(`A purchase names an unknown job ${purchase.jobNumber}.`);
    const materialStatus = purchase.status === "closed" ? "received" : purchase.status;
    const request = await write<{ id: number }>(
      q,
      `insert into purchase_requests
        (field_job_id, status, note, requested_by, shop_id, vendor, ordered_by, received_by, owner_user_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $4)
       returning id`,
      [
        fieldId,
        purchase.status,
        purchase.note,
        owner.userId,
        shopId,
        purchase.vendor,
        purchase.status === "requested" ? "" : owner.userId,
        purchase.status === "closed" ? owner.userId : "",
      ],
    );
    const requestId = request[0]!.id;
    const costIds = jobCodes.get(purchase.jobNumber);
    for (const line of purchase.lines) {
      const part = parts.get(line.partNumber);
      const codeId = costIds?.get(line.costCode);
      if (!codeId) throw new Error(`Cost code ${line.costCode} was not on the job.`);
      const described =
        demo.parts.find((row) => row.partNumber === line.partNumber)?.description ??
        demo.assemblies.find((row) => row.partNumber === line.partNumber)?.description ??
        line.partNumber;
      await write(
        q,
        `insert into job_materials
          (field_job_id, part_id, part_number, description, unit, qty, unit_cost, cost_code_id, cost_code, status, request_id, created_by)
         values ($1, $2, $3, $4, 'ea', $5, $6, $7, $8, $9, $10, $11)`,
        [fieldId, part?.id ?? null, line.partNumber, described, line.qty, part?.unitCost ?? 0, codeId, line.costCode, materialStatus, requestId, owner.userId],
      );
    }
  }
}
