#!/usr/bin/env node
/**
 * crok doctor [--all] [--strict-volumes] [--strict-math]
 * Prints each registered name as set or missing. Never prints values.
 * GETs the office signer on the office container (/healthcheck and /crok/session). A 502
 * names tank/crok-cubby. The office URL is VITE_ONLYOFFICE_URL. No credentials.
 * When GUAC_URL and GUAC_JSON_SECRET are set, missing GUAC_RDP_USERNAME or
 * GUAC_RDP_PASSWORD is a failure. Names only. Values are not printed.
 * A file module with no adopted or ready volume is a WARN. That warning
 * exits 1 only with --strict-volumes. --strict-math exits 1 when the
 * read-only money counts are not zero. Without that flag the counts are
 * printed and the exit code stays the same. The crok CLI loads crok.env
 * and env.d before starting this process.
 */
import { probeScanner } from "./scan-gateway.mjs";
import { formatDoctor } from "./config-registry.mjs";
import { probeOfficeHealth } from "./office-health.mjs";
import { volumeCoverageReport } from "./volume-coverage.mjs";
import { mathDoctor } from "./math-doctor.mjs";
import { windowsSigninCheck } from "./windows-signin.mjs";
import { appRoleDoctor } from "./app-role-doctor.mjs";

const args = process.argv.slice(2);
const allowed = new Set(["--all", "--strict-volumes", "--strict-math"]);
if (args.some((a) => !allowed.has(a))) {
  console.error("usage: crok doctor [--all] [--strict-volumes] [--strict-math]");
  process.exit(2);
}
const { text, exitCode } = formatDoctor(process.env, { all: args.includes("--all") });
const coverage = await volumeCoverageReport(process.env, { strict: args.includes("--strict-volumes") });
const office = await probeOfficeHealth(process.env);
const windows = windowsSigninCheck(process.env);
const scan = await probeScanner(process.env, 3000);
const math = await mathDoctor(process.env, { strict: args.includes("--strict-math") });
const appRole = await appRoleDoctor(process.env);
let out = text.replace(/\s*$/, "");
if (coverage.warning) out = `${out}\n\n${coverage.warning.trim()}`;
if (office.ok) out = `${out}\n\n${office.detail}`;
else console.error(office.detail);
if (windows.sso && windows.ok) out = `${out}\n\n${windows.detail}`;
else if (!windows.ok) console.error(windows.detail);
if (scan.ok) out = `${out}\n\n${scan.detail}`;
else console.error(scan.detail);
if (math.text) out = `${out}\n\n${math.text}`;
if (appRole.text) out = `${out}\n\n${appRole.text}`;
process.stdout.write(`${out}\n`);
process.exit(coverage.fail || !windows.ok || !office.ok || !scan.ok || math.fail || appRole.fail ? 1 : exitCode);
