/**
 * Create and remove one test shop for security testing.
 *
 * Accounts use the same credential hash as setup, the same enroll grant as an
 * invite, the same estimate number shape as the desk, and the same role ranks
 * as contract review. The install owner (shop_owner) is not touched.
 * seedSystemRoles is not called: that repair rewrites employee access for every
 * shop, not only the one being created.
 *
 * Passwords are written to a mode 0600 file and are not returned.
 */
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { hashEmail } from "./auth/reset-core.ts";
import { grantEnroll, type Q } from "./auth/invite-core.ts";
import { hashCredentialPassword } from "./credential-password.ts";
import { APP_MODULES } from "./modules.ts";
import {
  TEST_SHOP_EXTRA_ROLES,
  TEST_SHOP_PASSWORD_DIR,
  TEST_SHOP_PASSWORD_MODE,
  TEST_SHOP_SEATS,
  TEST_SHOP_TAG,
  TestShopError,
  accessForRole,
  credentialFileBody,
  normalizePrefix,
  passwordFileInside,
  prefixProblem,
  roleRank,
  sampleNumbers,
  strongPassword,
  testShopDecision,
  testShopEmail,
  testShopNameProblem,
  testShopPasswordPath,
} from "./test-shop-core.ts";

export type { Q };
export { TestShopError, testShopDecision, TEST_SHOP_PASSWORD_DIR };

type AuditEvent = "test_shop_create" | "test_shop_remove";

export async function writeTestShopAudit(
  q: Q,
  input: { event: AuditEvent; userId?: string | null; email?: string; detail: string; actor: string },
): Promise<void> {
  const email = String(input.email ?? "").trim().toLowerCase();
  const detail = `${input.detail} by ${input.actor}`.slice(0, 300);
  await q(
    `insert into auth_event_log (event, user_id, email_hash, ip, detail) values ($1,$2,$3,'cli',$4)`,
    [input.event, input.userId ?? null, email ? hashEmail(email) : "", detail],
  );
}

async function tag(q: Q, shopId: string, relation: string, rowKey: string): Promise<void> {
  await q(`insert into test_shop_rows (shop_id, relation, row_key) values ($1,$2,$3)`, [shopId, relation, rowKey]);
}

export async function writeRootOnlyFile(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(dirname(path), 0o700);
  const handle = await open(path, "wx", TEST_SHOP_PASSWORD_MODE);
  try {
    await handle.writeFile(body);
    await handle.chmod(TEST_SHOP_PASSWORD_MODE);
  } finally {
    await handle.close();
  }
  const info = await lstat(path);
  if (info.isSymbolicLink() || (info.mode & 0o777) !== TEST_SHOP_PASSWORD_MODE) {
    await unlink(path).catch(() => {});
    throw new TestShopError("The password file was not mode 0600. Nothing was kept.", "PASSWORD_FILE");
  }
}

export async function unlinkTestShopPasswordFile(file: string, dir: string): Promise<boolean> {
  if (!file || !passwordFileInside(file, dir)) return false;
  let info;
  try {
    info = await lstat(file);
  } catch {
    return false;
  }
  if (info.isSymbolicLink() || !info.isFile()) return false;
  await unlink(file);
  return true;
}

export type CreatedTestShop = {
  shopId: string;
  name: string;
  prefix: string;
  seats: { key: string; label: string; role: string; email: string; rank: number | null }[];
  estimateNumber: string;
  jobNumber: string;
  passwordFile: string;
};

type Person = {
  key: string;
  local: string;
  role: string;
  label: string;
  name: string;
  email: string;
  password: string;
  hash: string;
  userId: string;
  employeeId: number;
  rank: number | null;
};

async function refuse(
  q: Q,
  event: AuditEvent,
  env: Record<string, string | undefined>,
  actor: string,
): Promise<void> {
  const decision = testShopDecision(env);
  if (decision.ok) return;
  await writeTestShopAudit(q, { event, detail: decision.code, actor });
  throw new TestShopError(decision.message, decision.code);
}

export async function createTestShop(
  q: Q,
  input: {
    env: Record<string, string | undefined>;
    name: string;
    prefix: string;
    actor: string;
    passwordDir?: string;
    now?: Date;
    hashPassword?: (password: string) => Promise<string>;
  },
): Promise<CreatedTestShop> {
  await refuse(q, "test_shop_create", input.env, input.actor);
  const name = input.name.trim();
  const nameError = testShopNameProblem(name);
  if (nameError) throw new TestShopError(nameError, "USAGE");
  const prefixError = prefixProblem(input.prefix);
  if (prefixError) throw new TestShopError(prefixError, "USAGE");
  const prefix = normalizePrefix(input.prefix);
  const existing = await q<{ shop_id: string }>(
    `select shop_id from test_shops where lower(btrim(name)) = lower(btrim($1))`,
    [name],
  );
  if (existing.length) {
    throw new TestShopError(`A test shop named "${name}" already exists. Remove it before creating another.`, "EXISTS");
  }
  const emails = TEST_SHOP_SEATS.map((seat) => testShopEmail(prefix, seat.local));
  const takenUser = await q<{ email: string }>(`select email from "user" where lower(email) = any($1::text[])`, [emails]);
  const takenEmployee = await q<{ email: string }>(
    `select email from employees where lower(email) = any($1::text[])`,
    [emails],
  );
  const takenOwner = await q<{ email: string }>(
    `select email from shop_owner where lower(email) = any($1::text[])`,
    [emails],
  );
  const taken = takenUser[0]?.email || takenEmployee[0]?.email || takenOwner[0]?.email;
  if (taken) throw new TestShopError(`Refusing: ${taken} already has an account. Nothing was created.`, "EMAIL_TAKEN");

  const hashPassword = input.hashPassword ?? hashCredentialPassword;
  const shopId = randomUUID();
  const moduleIds = APP_MODULES.map((mod) => mod.id);
  const drafted: Omit<Person, "employeeId">[] = [];
  for (const seat of TEST_SHOP_SEATS) {
    const email = testShopEmail(prefix, seat.local);
    const password = strongPassword(email);
    drafted.push({
      ...seat,
      email,
      password,
      hash: await hashPassword(password),
      userId: seat.key === "owner" ? shopId : randomUUID(),
      rank: roleRank(seat.role, seat.label),
    });
  }

  await q(
    `insert into test_shops (shop_id, name, email_prefix, password_file) values ($1,$2,$3,'')`,
    [shopId, name, prefix],
  );
  const people: Person[] = [];
  for (const person of drafted) {
    await q(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1,$2,$3,true,now(),now())`,
      [person.userId, person.name, person.email],
    );
    await tag(q, shopId, "user", person.userId);
    const accountId = randomUUID();
    await q(
      `insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1,$2,'credential',$3,$4,now(),now())`,
      [accountId, person.userId, person.userId, person.hash],
    );
    await tag(q, shopId, "account", accountId);
    await grantEnroll(q, person.userId, "invite");
    await tag(q, shopId, "auth_enroll_ok", person.userId);
    const employee = await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name, email, role, active, is_test)
       values ($1,$2,$3,$4,$5,true,true) returning id`,
      [shopId, person.userId, person.name, person.email, person.role],
    );
    const employeeId = Number(employee[0]?.id);
    if (!employeeId) throw new TestShopError("The employee row was not created.", "EMPLOYEE");
    await tag(q, shopId, "employees", String(employeeId));
    const access = accessForRole(person.role, moduleIds);
    for (const moduleId of moduleIds) {
      await q(`insert into employee_access (employee_id, module_id, access) values ($1,$2,$3)`, [
        employeeId,
        moduleId,
        access[moduleId] ?? "none",
      ]);
      await tag(q, shopId, "employee_access", `${employeeId}\t${moduleId}`);
    }
    people.push({ ...person, employeeId });
  }

  const roles = [
    ...TEST_SHOP_SEATS.map((seat) => ({ role: seat.role, label: seat.label, system: seat.system })),
    ...TEST_SHOP_EXTRA_ROLES,
  ];
  for (const role of roles) {
    const rank = roleRank(role.role, role.label);
    const row = await q<{ id: number }>(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults, rank)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [shopId, role.role, role.label, role.system, JSON.stringify(accessForRole(role.role, moduleIds)), rank],
    );
    const roleId = Number(row[0]?.id);
    if (!roleId) throw new TestShopError("The role row was not created.", "ROLE");
    await tag(q, shopId, "shop_roles", String(roleId));
  }

  const numbers = sampleNumbers(input.now);
  const pm = people.find((person) => person.key === "pm");
  const project = await q<{ id: number }>(
    `insert into projects (
       user_id, year, seq, number, estimate_number, name, client, description, status, is_test, created_by, pm_owner
     ) values ($1,$2,1,$3,$3,$4,$5,$6,'estimate',true,$7,$8) returning id`,
    [
      shopId,
      numbers.year,
      numbers.estimateNumber,
      "Sample estimate",
      "Sample Client",
      "Sample description",
      TEST_SHOP_TAG,
      "Sample PM",
    ],
  );
  const projectId = Number(project[0]?.id);
  if (!projectId) throw new TestShopError("The estimate was not created.", "ESTIMATE");
  await tag(q, shopId, "projects", String(projectId));
  const job = await q<{ id: number }>(
    `insert into field_jobs (
       user_id, number, name, client, industry, source_ref, source_rev, snapshot, year, shop_id,
       source_project_id, pm_employee_id, is_test
     ) values ($1,$2,$3,$4,'General',$5,0,'{}',$6,$7,$8,$9,true) returning id`,
    [
      shopId,
      numbers.jobNumber,
      "Sample job",
      "Sample Client",
      numbers.estimateNumber,
      numbers.year,
      shopId,
      projectId,
      pm?.employeeId ?? null,
    ],
  );
  const jobId = Number(job[0]?.id);
  if (!jobId) throw new TestShopError("The job was not created.", "JOB");
  await tag(q, shopId, "field_jobs", String(jobId));

  const dir = input.passwordDir?.trim() || TEST_SHOP_PASSWORD_DIR;
  const passwordFile = testShopPasswordPath(dir, name, shopId);
  const body = credentialFileBody({
    name,
    shopId,
    rows: drafted.map((person) => ({
      key: person.key,
      name: person.name,
      email: person.email,
      password: person.password,
    })),
  });
  let wrote = false;
  try {
    await writeRootOnlyFile(passwordFile, body);
    wrote = true;
    await q(`update test_shops set password_file = $2 where shop_id = $1`, [shopId, passwordFile]);
    await writeTestShopAudit(q, {
      event: "test_shop_create",
      userId: shopId,
      email: testShopEmail(prefix, "owner"),
      detail: `created ${name}`,
      actor: input.actor,
    });
  } catch (err) {
    if (wrote) await unlink(passwordFile).catch(() => {});
    throw err;
  }

  return {
    shopId,
    name,
    prefix,
    seats: people.map((person) => ({
      key: person.key,
      label: person.label,
      role: person.role,
      email: person.email,
      rank: person.rank,
    })),
    estimateNumber: numbers.estimateNumber,
    jobNumber: numbers.jobNumber,
    passwordFile,
  };
}

type ShopRow = { shop_id: string; name: string; password_file: string };

async function gone(q: Q, deleted: unknown[], stillSql: string, params: unknown[]): Promise<void> {
  if (deleted.length) return;
  const still = await q(stillSql, params);
  if (still.length) throw new TestShopError("Refusing to remove a row that is not tagged as this test shop.", "UNTAGGED");
}

async function deleteTagged(q: Q, shopId: string, relation: string, rowKey: string): Promise<void> {
  if (relation === "employee_access") {
    const tab = rowKey.indexOf("\t");
    const employeeId = Number(rowKey.slice(0, tab));
    const moduleId = rowKey.slice(tab + 1);
    const deleted = await q(
      `delete from employee_access a
        using employees e
        where a.employee_id = $1 and a.module_id = $2
          and e.id = a.employee_id and e.shop_id = $3 and e.is_test = true
        returning a.employee_id`,
      [employeeId, moduleId, shopId],
    );
    await gone(q, deleted, `select 1 as ok from employee_access where employee_id = $1 and module_id = $2`, [
      employeeId,
      moduleId,
    ]);
    return;
  }
  if (relation === "auth_enroll_ok") {
    const deleted = await q(
      `delete from auth_enroll_ok
        where user_id = $1
          and user_id in (select row_key from test_shop_rows where shop_id = $2 and relation = 'user')
        returning user_id`,
      [rowKey, shopId],
    );
    await gone(q, deleted, `select 1 as ok from auth_enroll_ok where user_id = $1`, [rowKey]);
    return;
  }
  if (relation === "account") {
    const deleted = await q(
      `delete from account a
        where a.id = $1 and a."providerId" = 'credential'
          and a."userId" in (select row_key from test_shop_rows where shop_id = $2 and relation = 'user')
          and exists (
            select 1 from "user" u
            where u.id = a."userId" and lower(u.email) like '%@example.test'
          )
        returning a.id`,
      [rowKey, shopId],
    );
    await gone(q, deleted, `select 1 as ok from account where id = $1`, [rowKey]);
    return;
  }
  if (relation === "user") {
    const deleted = await q(
      `delete from "user" u
        where u.id = $1
          and lower(u.email) like '%@example.test'
          and not exists (select 1 from shop_owner o where lower(o.email) = lower(u.email))
          and not exists (select 1 from employees e where e.user_id = u.id and e.shop_id <> $2)
        returning u.id`,
      [rowKey, shopId],
    );
    await gone(q, deleted, `select 1 as ok from "user" where id = $1`, [rowKey]);
    return;
  }
  if (relation === "field_jobs") {
    const deleted = await q(
      `delete from field_jobs
        where id = $1 and shop_id = $2 and is_test = true
        returning id`,
      [Number(rowKey), shopId],
    );
    await gone(q, deleted, `select 1 as ok from field_jobs where id = $1`, [Number(rowKey)]);
    return;
  }
  if (relation === "projects") {
    const deleted = await q(
      `delete from projects
        where id = $1 and user_id = $2 and is_test = true and created_by = $3
        returning id`,
      [Number(rowKey), shopId, TEST_SHOP_TAG],
    );
    await gone(q, deleted, `select 1 as ok from projects where id = $1`, [Number(rowKey)]);
    return;
  }
  if (relation === "employees") {
    const deleted = await q(
      `delete from employees where id = $1 and shop_id = $2 and is_test = true returning id`,
      [Number(rowKey), shopId],
    );
    await gone(q, deleted, `select 1 as ok from employees where id = $1`, [Number(rowKey)]);
    return;
  }
  if (relation === "shop_roles") {
    const deleted = await q(`delete from shop_roles where id = $1 and shop_id = $2 returning id`, [
      Number(rowKey),
      shopId,
    ]);
    await gone(q, deleted, `select 1 as ok from shop_roles where id = $1`, [Number(rowKey)]);
    return;
  }
  throw new TestShopError("Refusing to remove a row that is not tagged as this test shop.", "UNTAGGED");
}

const DELETE_ORDER = [
  "employee_access",
  "auth_enroll_ok",
  "account",
  "user",
  "field_jobs",
  "projects",
  "employees",
  "shop_roles",
];

export type RemovedTestShop = { shopId: string; name: string; passwordFile: string };

export async function removeTestShop(
  q: Q,
  input: {
    env: Record<string, string | undefined>;
    name: string;
    confirm: string;
    actor: string;
  },
): Promise<RemovedTestShop> {
  await refuse(q, "test_shop_remove", input.env, input.actor);
  const name = input.name.trim();
  if (!name) throw new TestShopError("Pass --name with the test shop name.", "USAGE");
  const shops = await q<ShopRow>(
    `select shop_id, name, password_file from test_shops where lower(btrim(name)) = lower(btrim($1))`,
    [name],
  );
  const shop = shops[0];
  if (!shop) throw new TestShopError(`No test shop named "${name}". Nothing was deleted.`, "MISSING");
  if (input.confirm !== shop.name) {
    await writeTestShopAudit(q, { event: "test_shop_remove", detail: `cancelled ${shop.name}`, actor: input.actor });
    throw new TestShopError("Confirmation didn't match. Nothing changed.", "CANCELLED");
  }
  const rows = await q<{ relation: string; row_key: string }>(
    `select relation, row_key from test_shop_rows where shop_id = $1`,
    [shop.shop_id],
  );
  for (const relation of DELETE_ORDER) {
    for (const row of rows) {
      if (row.relation !== relation) continue;
      await deleteTagged(q, shop.shop_id, relation, row.row_key);
    }
  }
  await writeTestShopAudit(q, {
    event: "test_shop_remove",
    userId: shop.shop_id,
    detail: `removed ${shop.name}`,
    actor: input.actor,
  });
  const removed = await q(`delete from test_shops where shop_id = $1 returning shop_id`, [shop.shop_id]);
  if (!removed.length) throw new TestShopError(`No test shop named "${shop.name}". Nothing was deleted.`, "MISSING");
  return { shopId: shop.shop_id, name: shop.name, passwordFile: shop.password_file };
}
