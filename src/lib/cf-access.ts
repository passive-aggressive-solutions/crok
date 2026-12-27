/**
 * Cloudflare Access service-token headers for CROK's server-to-tunnel calls
 * (account, crm, files, local AI). The ClamAV scanner does not use this helper.
 *
 * Reads CF_ACCESS_CLIENT_ID + CF_ACCESS_CLIENT_SECRET. A pair is used only when
 * BOTH halves are set; otherwise no headers are added (hosts not behind Access
 * are unaffected). Never log the returned values.
 *
 * Scanner requests never send these headers. The LAN gateway uses CLAMAV_TOKEN
 * and CLAMAV_CA_FILE.
 */
type Env = Record<string, string | undefined>;

export const CF_ACCESS_PAIRS = [["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"]] as const;

function pick(env: Env, pairs: ReadonlyArray<readonly [string, string]>): Record<string, string> {
  for (const [idKey, secretKey] of pairs) {
    const id = (env[idKey] || "").trim();
    const secret = (env[secretKey] || "").trim();
    if (id && secret) return { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret };
  }
  return {};
}

/** Shared service token for books, CRM, files, and local AI. */
export function cfAccessHeaders(env: Env = process.env): Record<string, string> {
  return pick(env, CF_ACCESS_PAIRS);
}
