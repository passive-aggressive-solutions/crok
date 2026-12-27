import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const mig0078 = readFileSync(new URL("../../migrations/0078_estimate_signoff.sql", import.meta.url), "utf8");

describe("migration 0078 with app-created shop roles", () => {
  it("raises valid Project Manager rows and leaves unparseable defaults alone", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table approval_settings (shop_id text primary key, enabled boolean not null default true, timesheets boolean not null default true,
        receipts boolean not null default true, updated_by text not null default '', updated_at timestamptz not null default now());
      insert into approval_settings (shop_id) values ('*');
      create table projects (id serial primary key, user_id text not null, number text not null, status text not null default 'estimate');
      create table field_jobs (id serial primary key, user_id text not null, number text not null, name text not null default '',
        source_ref text not null default '', source_rev int not null default 0, year int, shop_id text);
      create table shop_roles (
        id serial primary key, shop_id text not null, slug text not null, label text not null,
        is_system boolean not null default false, defaults text not null default '{}', unique (shop_id, slug));
      insert into shop_roles (shop_id, slug, label, defaults) values
        ('doug', 'project-manager', 'Project Manager', '{"estimate":"view","job":"admin"}'),
        ('doug', 'project_manager', 'PM West', 'not-json'),
        ('doug', 'estimator', 'Estimator', 'not-json'),
        ('doug', 'pm2', 'Project Manager East', '{"estimate":"admin"}');
      create table employees (id serial primary key, shop_id text, user_id text, role text, active boolean default true);
      insert into employees (shop_id, user_id, role) values ('doug', 'pam', 'project-manager'), ('doug', 'bad', 'project_manager');
      create table employee_access (employee_id int, module_id text, access text, primary key (employee_id, module_id));
      insert into employee_access values (1, 'estimate', 'view'), (2, 'estimate', 'none');
    `);
    await db.exec(mig0078);
    await db.exec(mig0078);
    const roles = (await db.query<{ slug: string; defaults: string }>(`select slug, defaults from shop_roles order by slug`)).rows;
    const bySlug = Object.fromEntries(roles.map((r) => [r.slug, r.defaults]));
    assert.equal(JSON.parse(bySlug["project-manager"]!).estimate, "edit");
    assert.equal(JSON.parse(bySlug["project-manager"]!).job, "admin");
    assert.equal(JSON.parse(bySlug.pm2!).estimate, "admin");
    assert.equal(bySlug.project_manager, "not-json");
    assert.equal(bySlug.estimator, "not-json");
    const access = (await db.query<{ employee_id: number; access: string }>(`select employee_id, access from employee_access order by employee_id`)).rows;
    assert.deepEqual(access.map((a) => a.access), ["edit", "edit"]);
  });
});

describe("public careers pages", () => {
  it("serves /, /jobs and /sitemap.xml from the database", async () => {
    const { createServer } = await import("vite");
    const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
    try {
      const { handleCareersRequest } = await vite.ssrLoadModule("/src/lib/careers.server.ts");
      const { getSql } = await vite.ssrLoadModule("/src/lib/db.ts");
      const sql = await getSql();
      await sql.query(
        `insert into recruit_careers_site (shop_id, slug, company_name, website, enabled)
         values ('shop-public', 'acme', 'Acme Electric', '', true)
         on conflict (shop_id) do nothing`,
      );
      await sql.query(
        `insert into recruit_job (shop_id, title, department, location, state, remote, description, status, is_demo)
         values ('shop-public', 'Electrician', 'Field', 'Austin', 'TX', 'onsite', 'Run conduit.', 'open', false)`,
      );
      for (const path of ["/", "/jobs", "/sitemap.xml", "/privacy"]) {
        const res = await handleCareersRequest(new Request(`https://careers.crok.us.com${path}`, { headers: { host: "careers.crok.us.com" } }));
        const body = await res.text();
        assert.equal(res.status, 200, `${path} ${body.slice(0, 180)}`);
        assert.equal(body.includes("Something went wrong"), false);
      }
      const jobs = await handleCareersRequest(new Request("https://careers.crok.us.com/jobs", { headers: { host: "careers.crok.us.com" } }));
      const jobsHtml = await jobs.text();
      assert.match(jobsHtml, /Electrician/);
      assert.match(jobsHtml, /Coming soon/);
      assert.match(jobsHtml, /aria-disabled="true"/);
      assert.doesNotMatch(jobsHtml, /href="\/account\/signup"/);
      const map = await handleCareersRequest(new Request("https://careers.crok.us.com/sitemap.xml", { headers: { host: "careers.crok.us.com" } }));
      assert.match(await map.text(), /\/c\/acme\/jobs\//);

      const home = await handleCareersRequest(new Request("https://careers.crok.us.com/", { headers: { host: "careers.crok.us.com" } }));
      const homeHtml = await home.text();
      assert.equal(home.status, 200);
      assert.match(homeHtml, /Coming soon/);
      assert.doesNotMatch(homeHtml, /<a href="\/">Post your resume<\/a>/);
      assert.doesNotMatch(homeHtml, /href="\/account\/signup"/);

      const signup = await handleCareersRequest(new Request("https://careers.crok.us.com/account/signup", { headers: { host: "careers.crok.us.com" } }));
      const signupHtml = await signup.text();
      assert.equal(signup.status, 404);
      assert.match(signupHtml, /Coming soon/);
      assert.doesNotMatch(signupHtml, /name="password"/);
      const signupPost = await handleCareersRequest(new Request("https://careers.crok.us.com/account/signup", {
        method: "POST",
        headers: { host: "careers.crok.us.com", "content-type": "application/x-www-form-urlencoded" },
        body: "name=Ada&email=ada@example.com&password=correct-horse-battery&consent=yes",
      }));
      assert.equal(signupPost.status, 403);
      assert.doesNotMatch(await signupPost.text(), /name="password"/);
      const upload = await handleCareersRequest(new Request("https://careers.crok.us.com/account/resume", {
        method: "POST",
        headers: { host: "careers.crok.us.com", "content-type": "application/x-www-form-urlencoded" },
        body: "resume=x",
      }));
      assert.equal(upload.status, 403);

      const jobRow = await sql.query(`select id from recruit_job where shop_id = 'shop-public' order by id desc limit 1`);
      const jobId = jobRow[0]!.id;
      const detail = await handleCareersRequest(new Request(`https://careers.crok.us.com/c/acme/jobs/${jobId}`, { headers: { host: "careers.crok.us.com" } }));
      const detailHtml = await detail.text();
      assert.equal(detail.status, 200);
      assert.match(detailHtml, /Electrician/);
      assert.doesNotMatch(detailHtml, /type="file"/);
      assert.doesNotMatch(detailHtml, /multipart\/form-data/);
      assert.match(detailHtml, /"directApply":false/);
      const pendingBefore = await sql.query(`select count(*)::int as n from recruit_careers_pending where shop_id = 'shop-public'`);
      const apply = await handleCareersRequest(new Request(`https://careers.crok.us.com/c/acme/jobs/${jobId}`, {
        method: "POST",
        headers: { host: "careers.crok.us.com", "content-type": "multipart/form-data; boundary=x" },
        body: "--x--",
      }));
      assert.equal(apply.status, 403);
      const pendingAfter = await sql.query(`select count(*)::int as n from recruit_careers_pending where shop_id = 'shop-public'`);
      assert.equal(pendingAfter[0]!.n, pendingBefore[0]!.n);

      await sql.query(
        `insert into company_module (module_id, installed, ready) values ('recruit_seeker_resumes', true, false)
         on conflict (module_id) do update set installed = true`,
      );
      const applyOn = await handleCareersRequest(new Request(`https://careers.crok.us.com/c/acme/jobs/${jobId}`, {
        method: "POST",
        headers: { host: "careers.crok.us.com" },
      }));
      assert.equal(applyOn.status, 503);
      const pendingStill = await sql.query(`select count(*)::int as n from recruit_careers_pending where shop_id = 'shop-public'`);
      assert.equal(pendingStill[0]!.n, pendingBefore[0]!.n);
      await sql.query(`update company_module set installed = false where module_id = 'recruit_seeker_resumes'`);
    } finally {
      // The embedded database is created inside the Vite module graph, so the
      // test-runner close hook does not see it. Close it before the server or
      // the worker keeps the event loop open and is killed.
      try {
        const db = await vite.ssrLoadModule("/src/lib/db.ts");
        if (typeof db.getPglite === "function") await (await db.getPglite()).close();
      } catch {
        /* already closed */
      }
      await vite.close();
    }
  });
});

it("careers failures are logged with a stack and hidden from visitors", () => {
  const mw = readFileSync(new URL("../../server/middleware/crok-careers.ts", import.meta.url), "utf8");
  assert.match(mw, /const detail = err instanceof Error \? \(err\.stack \?\? err\.message\) : String\(err\)/);
  assert.match(mw, /console\.error\(`\[crok-careers\] request failed\\n\$\{detail\}`\)/);
  assert.match(mw, /new Response\("Something went wrong\. Please try again later\."/);
  const db = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
  assert.match(db, /A request must not migrate/);
  assert.doesNotMatch(db, /applyNeonMigrations/);
});
