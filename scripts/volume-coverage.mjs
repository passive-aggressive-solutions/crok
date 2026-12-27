/**
 * crok doctor and crok update. Prints a WARN when a file module has no
 * adopted or ready volume. Exits 0 unless --strict-volumes.
 * Never prints DATABASE_URL or any other secret.
 */
import { missingFileVolumes, volumeCoverageWarning } from "./volume-coverage-core.mjs";

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ strict?: boolean }} [opts]
 * @returns {Promise<{ warning: string, fail: boolean }>}
 */
export async function volumeCoverageReport(env, opts = {}) {
  const strict = opts.strict === true;
  const url = String(env.DATABASE_URL ?? "").trim();
  if (!/^postgres(ql)?:\/\//i.test(url)) return { warning: "", fail: false };
  let rows = null;
  try {
    const { databaseUrlForClient, pgClientOptions } = await import("./db-ca.mjs");
    const pg = (await import("pg")).default;
    const db = new pg.Client(pgClientOptions(databaseUrlForClient(env), { connectionTimeoutMillis: 5000 }));
    try {
      await db.connect();
      const res = await db.query(
        `select m.module_id as "moduleId", v.status, v.dataset
           from company_module_volume m
           join storage_volume v on v.id = m.volume_id
          where v.status <> 'retired'`,
      );
      rows = res.rows;
    } finally {
      try {
        await db.end();
      } catch {
        /* the warning is enough */
      }
    }
  } catch {
    return {
      warning:
        "WARN  Could not read volume assignments. File uploads may be refused until an owner checks Company Modules → Volumes.",
      fail: strict,
    };
  }
  const missing = missingFileVolumes(rows, env);
  return { warning: volumeCoverageWarning(missing), fail: strict && missing.length > 0 };
}

const isMain = process.argv[1] && process.argv[1].endsWith("volume-coverage.mjs");
if (isMain) {
  const strict = process.argv.includes("--strict-volumes");
  const report = await volumeCoverageReport(process.env, { strict });
  if (report.warning) process.stdout.write(`${report.warning}\n`);
  process.exit(report.fail ? 1 : 0);
}
