/**
 * graphile-worker tasks for crok-worker. Mail, deferred Ollama, and the public job feed.
 * Reports and payroll stay in the request (see src/lib/long-job.ts).
 *
 * Shop isolation: a mail job loads system_mail_settings for its shopId only.
 * An empty shopId uses env SMTP and never the latest enabled shop row.
 * The worker does not re-check the user's session. The request that queued
 * the job already did.
 */
import pg from "pg";
import nodemailer from "nodemailer";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { parseMailJob, parseOllamaJob } from "../src/lib/jobs-core.ts";
import { resolveMail, transportOptions } from "../src/lib/system-mail-core.ts";
import { openSecret } from "../src/lib/system-mail-secret.ts";
import { labGpuPauseFor } from "../src/lib/lab-gpu-core.ts";
import { ollamaRequest, setLabGpuReader } from "../src/lib/ollama.ts";
import { parseFeedJob } from "../src/lib/job-feed-core.ts";
import { runJobFeed } from "../src/lib/job-feed-sync.ts";
import { demoRecipientAllowed } from "../src/lib/industry-demo/core.ts";

/** Status writes commit outside the job transaction, which rolls back on throw. */
let statusPool = null;
function statusClient() {
  const url = databaseUrlForClient(process.env);
  if (!url) return null;
  if (!statusPool) {
    statusPool = new pg.Pool(pgClientOptions(url, { max: 2 }));
    statusPool.on("error", (err) => console.error("[crok-worker] status pool:", err.message));
  }
  return statusPool;
}

async function markRecruit(id, shopId, status, error) {
  if (!id || !shopId) return;
  const pool = statusClient();
  if (!pool) return;
  await pool.query(
    `update recruit_message set status = $3, error = $4 where id = $1 and shop_id = $2`,
    [id, shopId, status, String(error ?? "").slice(0, 300)],
  );
}

async function loadShopMail(helpers, shopId) {
  const r = await helpers.query(
    `select host, port, username, password_sealed, from_address, enabled
       from system_mail_settings where shop_id = $1`,
    [shopId],
  );
  const row = r.rows[0];
  if (!row || !row.enabled) return null;
  return {
    host: row.host,
    port: row.port,
    username: row.username,
    password: openSecret(row.password_sealed),
    fromAddress: row.from_address,
    enabled: row.enabled,
  };
}

async function demoOwnerEmail(helpers, shopId) {
  if (!shopId) return null;
  try {
    const found = await helpers.query(`select owner_email from demo_company where shop_id = $1`, [shopId]);
    return found.rows[0]?.owner_email ?? null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/demo_company|does not exist|42P01/i.test(message)) return null;
    throw err;
  }
}

export async function send_mail(payload, helpers) {
  const job = parseMailJob(payload);
  const gate = demoRecipientAllowed(await demoOwnerEmail(helpers, job.shopId), job.to);
  if (!gate.ok) {
    await markRecruit(job.messageId, job.shopId, "failed", gate.reason);
    throw new Error(gate.reason);
  }
  const stored = job.channel === "system" && job.shopId ? await loadShopMail(helpers, job.shopId) : null;
  const resolved = resolveMail(job.channel, process.env, stored);
  if (resolved.mode === "off") throw new Error(resolved.reason);
  if (resolved.mode === "console") {
    console.log(`[crok-worker] mail to ${job.to}: ${job.subject}\n${job.text}`);
    await markRecruit(job.messageId, job.shopId, "logged", "");
    return;
  }
  try {
    const transport = nodemailer.createTransport(transportOptions(resolved.smtp));
    await transport.sendMail({
      from: job.from ?? resolved.smtp.from,
      to: job.to,
      replyTo: job.replyTo || undefined,
      subject: job.subject,
      text: job.text,
      ...(job.icalEvent ? { icalEvent: job.icalEvent } : {}),
      ...(job.attachments ? { attachments: job.attachments } : {}),
    });
    await markRecruit(job.messageId, job.shopId, "sent", "");
  } catch (err) {
    const last = helpers.job.attempts >= helpers.job.max_attempts;
    if (last) await markRecruit(job.messageId, job.shopId, "failed", err instanceof Error ? err.message : err);
    throw err;
  }
}

function missingLabTable(err) {
  const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /does not exist|undefined_table|undefined_column/i.test(message);
}

setLabGpuReader(async () => {
  const pool = statusClient();
  if (!pool) return null;
  try {
    return await labGpuPauseFor(async (text, params) => (await pool.query(text, params ?? [])).rows, "chat");
  } catch (err) {
    if (missingLabTable(err)) return null;
    throw err;
  }
});

export async function ollama(payload) {
  const job = parseOllamaJob(payload);
  await ollamaRequest(job.path, job.body);
}

/** Nightly public job-board fetch. Logs counts and timings only. */
export async function fetch_job_feed(payload) {
  const job = parseFeedJob(payload);
  const pool = statusClient();
  if (!pool) throw new Error("database is not configured");
  const sql = {
    query: async (text, params) => (await pool.query(text, params)).rows,
  };
  await runJobFeed(sql, { force: job.force, env: process.env });
}

/** Daily industry-demo removal. Counts only. The route deletes expired copies and expired unconfirmed demo users. */
export async function wipe_industry_demos() {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) throw new Error("CRON_SECRET is not set");
  const port = process.env.PORT || 3000;
  const res = await fetch(`http://127.0.0.1:${port}/api/demo-wipe`, {
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(300000),
  });
  const text = await res.text();
  console.log(`[crok-worker] demo-wipe ${res.status} ${text.slice(0, 200)}`);
  if (!res.ok) throw new Error(`demo wipe failed (${res.status})`);
}

/** Manufacturing outbox and late items. Counts only. A closed module delivers nothing. */
export async function sweep_mfg_notices() {
  const pool = statusClient();
  if (!pool) throw new Error("database is not configured");
  const helpers = { query: (text, params) => pool.query(text, params) };
  const { runMfgNoticeSweep, setMfgNoticeMailer } = await import("../src/lib/manufacturing/notify.ts");
  setMfgNoticeMailer(async (mail) => {
    const gate = demoRecipientAllowed(await demoOwnerEmail(helpers, mail.shopId), mail.to);
    if (!gate.ok) throw new Error(gate.reason);
    const stored = await loadShopMail(helpers, mail.shopId);
    const resolved = resolveMail("system", process.env, stored);
    if (resolved.mode === "off") throw new Error(resolved.reason);
    if (resolved.mode === "console") {
      console.log(`[crok-worker] mfg notice to ${mail.to}: ${mail.subject}\n${mail.text}`);
      return;
    }
    const transport = nodemailer.createTransport(transportOptions(resolved.smtp));
    await transport.sendMail({
      from: resolved.smtp.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
    });
  });
  const q = async (text, params) => (await pool.query(text, params)).rows;
  // Shortage links are forced to the shop. Each shop's late-PO read runs on one
  // checked-out connection inside its own transaction with crok.shop_id set.
  const inShop = async (shopId, fn) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('crok.shop_id', $1, true), set_config('crok.user_id', '', true)", [shopId]);
      const out = await fn(async (text, params) => (await client.query(text, params)).rows);
      await client.query("commit");
      return out;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  };
  const result = await runMfgNoticeSweep(q, new Date(), inShop);
  console.log(`[crok-worker] mfg notices delivered ${result.delivered} late ${result.late} mailed ${result.mailed} closed ${result.closed}`);
}

/** Nightly Knox sweep. Counts only. The route deletes the host object, then the row. */
export async function sweep_knox_drops() {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) throw new Error("CRON_SECRET is not set");
  const port = process.env.PORT || 3000;
  const res = await fetch(`http://127.0.0.1:${port}/api/knox-sweep`, {
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(300000),
  });
  const text = await res.text();
  console.log(`[crok-worker] knox-sweep ${res.status} ${text.slice(0, 200)}`);
  if (res.status === 503) return;
  if (!res.ok) throw new Error(`knox sweep failed (${res.status})`);
}

const tasks = { send_mail, ollama, fetch_job_feed, sweep_knox_drops, sweep_mfg_notices, wipe_industry_demos };
export default tasks;
