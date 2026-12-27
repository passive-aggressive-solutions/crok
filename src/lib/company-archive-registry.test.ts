/**
 * Every table in migrations/*.sql is owned or excluded.
 *
 * The file set is the non-recursive migrations glob schema drift applies.
 * Table names come from the same create, drop, and rename pass scripts/ai-map.mjs
 * uses. `_migrations` is created by the migrator, not by a migration file.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MODULE_REGISTRY } from "./modules.ts";
import {
  ARCHIVE_EXCLUDED_NAMES,
  ARCHIVE_EXPORT_ONLY_NAMES,
  ARCHIVE_OWNED_NAMES,
  ARCHIVE_EMPTY_MODULES,
  COMPANY_EXCLUDED,
  COMPANY_TABLES,
} from "./company-archive-registry.ts";

/** Names company-archive-core skipped before this registry. `_migrations` is the one addition. */
const EXCLUDED_BEFORE_REGISTRY = [
  "account",
  "acct_coa_template",
  "approved_emails",
  "assistant_prefs",
  "assistant_seen",
  "auth_enroll_ok",
  "auth_event_log",
  "auth_lockout",
  "auth_token",
  "chat_mute",
  "chat_prefs",
  "cockpit_modules",
  "coder_credentials",
  "coder_jobs",
  "coder_runner",
  "coder_skill_flags",
  "company",
  "company_module",
  "company_module_volume",
  "crok_0174_row",
  "crok_setup",
  "crok_setup_token",
  "deploy_steps",
  "deploys",
  "helper_knowledge",
  "ingest_devices",
  "ingest_samples",
  "ingest_samples_1m",
  "job_file_move_log",
  "knox_drops",
  "lxc_labels",
  "lxc_metric_hours",
  "module_file_backfill_log",
  "network_device",
  "pid_knobs",
  "pid_person_role",
  "pid_person_score",
  "pid_samples",
  "pid_tuning",
  "pid_tuning_audit",
  "recruit_careers_hit",
  "recruit_feed_board",
  "recruit_feed_listing",
  "recruit_feed_run",
  "recruit_feed_settings",
  "resource_kinds",
  "seeker_account",
  "seeker_cert",
  "seeker_consent",
  "seeker_file",
  "seeker_mfa",
  "seeker_profile",
  "seeker_session",
  "seeker_skill",
  "seeker_user",
  "seeker_verification",
  "sentinel_samples",
  "session",
  "shop_drops",
  "shop_groups",
  "shop_mfa",
  "shop_mfa_ok",
  "shop_owner",
  "storage_pool_usage",
  "storage_tenant_parent",
  "storage_volume",
  "storage_volume_job",
  "storage_volume_replication_policy",
  "storage_volume_snapshot",
  "storage_volume_snapshot_policy",
  "time_codes",
  "time_holidays",
  "time_prefs",
  "time_tasks",
  "user",
  "user_home_prefs",
  "user_prefs",
  "user_theme",
  "vault_pockets",
  "verification",
];

const NEEDS_SCOPE = [
  "bid_upload_chunks",
  "employee_groups",
  "employee_records",
  "estimate_hour_rates",
  "file_upload_chunks",
  "hour_types",
  "job_cost_codes",
  "job_materials",
  "part_hours",
  "price_list_row_hours",
  "time_segments",
];

/** Host rows and authenticator rows added after the first registry. */
const EXCLUSIONS_ADDED_LATER = [
  "system_import_events",
  "system_import_files",
  "system_import_models",
  "system_import_tasks",
  "system_imports",
  "_migrations",
  "crok_worker_pulse",
  "demo_lead_settings",
  "gpu_demo_day",
  "gpu_lease",
  "lab_gpu_audit",
  "lab_gpu_mode",
      "lab_share_links",
      "lab_share_visits",
      "showcase_links",
      "showcase_sessions",
      "showcase_visits",
  "owner_merge_approvals",
  "owner_deploy_approvals",
  "coder_autonomy_settings",
  "shop_mfa_challenge",
  "shop_mfa_hold",
  "shop_mfa_method",
  "shop_mfa_offer",
  "shop_mfa_passkey",
  "shop_mfa_step",
  "call_phone_rings",
  "call_push_devices",
  "pipeline_live_events",
  "pipeline_stage_events",
  "crok_alert_rule",
  "crok_alert",
  "crok_lan_only",
  "system_patch_notice",
  "user_flags",
  "remote_gate_audit",
  "estimate_shop_backfill_report",
  "crok_shop_wipe_gate",
  "shop_wipe_audit",
];

function dupes(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (seen.has(name)) out.push(name);
    seen.add(name);
  }
  return out;
}

function baseType(type: string): string {
  return type.replace(/\*.*$/, "").replace(/>.*/, "");
}

type ParsedTable = { name: string; columns: { name: string; type: string }[] };

/** Same create/drop/rename pass as scripts/ai-map.mjs, over migrations/*.sql only. */
function migrationTables(): ParsedTable[] {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const src = `
    import { migrationTables } from "./scripts/ai-map.mjs";
    process.stdout.write(JSON.stringify(migrationTables()));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", src], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(out) as ParsedTable[];
}

describe("company archive registry", () => {
  const parsed = migrationTables();
  const columns = new Map(parsed.map((table) => [table.name, table.columns]));

  it("covers every migration table and names no missing table", () => {
    const known = new Set(parsed.map((table) => table.name));
    known.add("_migrations");
    assert.equal(parsed.some((table) => table.name === "_crok_0097_shops"), false);
    assert.equal(known.has("employees"), true);
    assert.equal(known.has("demo_company"), true);
    assert.deepEqual(dupes(COMPANY_TABLES.map((row) => row.table)), []);
    assert.deepEqual(dupes(COMPANY_EXCLUDED.map((row) => row.table)), []);
    const owned = new Set(COMPANY_TABLES.map((row) => row.table));
    const excluded = new Set(COMPANY_EXCLUDED.map((row) => row.table));
    const both = [...owned].filter((name) => excluded.has(name));
    assert.deepEqual(both, []);
    const missing = [...known].filter((name) => !owned.has(name) && !excluded.has(name)).sort();
    const extra = [...owned, ...excluded].filter((name) => !known.has(name)).sort();
    assert.deepEqual(missing, [], `tables missing from the registry:\n${missing.join("\n")}`);
    assert.deepEqual(extra, [], `registry names that are not tables:\n${extra.join("\n")}`);
    assert.equal(owned.size + excluded.size, known.size);
  });

  it("keeps the archive skip list and leaves ai_access export-only", () => {
    const now = [...ARCHIVE_EXCLUDED_NAMES].sort();
    const before = [...EXCLUDED_BEFORE_REGISTRY].sort();
    const added = now.filter((name) => !before.includes(name));
    const removed = before.filter((name) => !now.includes(name));
    assert.deepEqual(added, [...EXCLUSIONS_ADDED_LATER].sort());
    assert.deepEqual(removed, []);
    assert.deepEqual(
      COMPANY_TABLES.filter((row) => row.exportOnly).map((row) => row.table),
      ["ai_access", "api_audit", "module_scope_audit"],
    );
    assert.equal(ARCHIVE_EXPORT_ONLY_NAMES.has("ai_access"), true);
    assert.equal(ARCHIVE_EXCLUDED_NAMES.has("ai_access"), false);
    assert.equal(ARCHIVE_OWNED_NAMES.has("ai_access"), true);
    assert.deepEqual(
      COMPANY_TABLES.filter((row) => row.needsScope).map((row) => row.table).sort(),
      NEEDS_SCOPE,
    );
    for (const name of NEEDS_SCOPE) {
      assert.equal(ARCHIVE_EXCLUDED_NAMES.has(name), false, name);
      assert.equal(ARCHIVE_OWNED_NAMES.has(name), true, name);
    }
  });

  it("lists manufacturing modules that own no tables yet", () => {
    const ids = new Set(MODULE_REGISTRY.map((mod) => mod.id));
    const owners = new Set(COMPANY_TABLES.map((row) => row.owner));
    assert.deepEqual([...ARCHIVE_EMPTY_MODULES], []);
    for (const id of ARCHIVE_EMPTY_MODULES) {
      assert.equal(ids.has(id), true, id);
      assert.equal(owners.has(id), false, id);
    }
  });

  it("gives every exclusion a one-line reason and a real module owner", () => {
    const ids = new Set(MODULE_REGISTRY.map((mod) => mod.id));
    assert.equal(ids.has("core"), false);
    for (const row of COMPANY_EXCLUDED) {
      assert.equal(row.reason, row.reason.trim(), row.table);
      assert.ok(row.reason.length > 0, row.table);
      assert.equal(row.reason.includes("\n"), false, row.table);
    }
    for (const row of COMPANY_TABLES) {
      assert.ok(row.owner === "core" || ids.has(row.owner), `${row.table} ${row.owner}`);
    }
  });

  it("lists the file columns the table actually has", () => {
    for (const row of COMPANY_TABLES) {
      const cols = new Map((columns.get(row.table) ?? []).map((col) => [col.name, baseType(col.type)]));
      assert.ok(cols.size > 0, row.table);
      for (const col of columns.get(row.table) ?? []) {
        const type = baseType(col.type);
        if (type === "bytea") {
          assert.ok(row.blobs.some((blob) => blob.store === "bytea" && blob.column === col.name), `${row.table}.${col.name}`);
        }
        if (col.name === "storage_key") {
          assert.ok(row.blobs.some((blob) => blob.store === "disk" && blob.column === "storage_key"), row.table);
        }
        if (col.name === "volume_key") {
          assert.ok(row.blobs.some((blob) => blob.store === "volume" && blob.column === "volume_key"), row.table);
        }
      }
      if (cols.has("host_id") && cols.has("volume_id")) {
        assert.ok(row.blobs.some((blob) => blob.store === "volume" && blob.column === "host_id"), row.table);
      }
      const seen = new Set<string>();
      for (const blob of row.blobs) {
        assert.equal(seen.has(blob.column), false, `${row.table}.${blob.column}`);
        seen.add(blob.column);
        assert.ok(cols.has(blob.column), `${row.table}.${blob.column}`);
        if (blob.store === "bytea") assert.equal(cols.get(blob.column), "bytea", `${row.table}.${blob.column}`);
        if (blob.store === "disk") assert.equal(blob.column, "storage_key");
      }
    }
    const files = COMPANY_TABLES.find((row) => row.table === "field_files");
    assert.ok(files?.blobs.some((blob) => blob.store === "volume" && blob.column === "body"));
  });

  it("is the list export, restore, and reset read", () => {
    const core = readFileSync(new URL("./company-archive-core.ts", import.meta.url), "utf8");
    assert.match(core, /ARCHIVE_EXCLUDED_NAMES/);
    assert.match(core, /ARCHIVE_OWNED_NAMES/);
    assert.match(core, /ARCHIVE_EXPORT_ONLY_NAMES/);
    assert.match(core, /knox_drops/);
    assert.match(core, /!OWNED\.has\(row\.table_name\)/);
    assert.doesNotMatch(core, /const EXCLUDED = new Set\(\[/);
  });
});
