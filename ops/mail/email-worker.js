// CROK Mail inbound: Cloudflare Email Worker for lab.crok.us.com (deploy only after the owner approves Email Routing).
// Route: Email Routing (lab.crok.us.com) > per-address or catch-all > "Send to a Worker" > crok-mail-inbound.
// Path: Cloudflare MX -> this Worker -> https://mail-in-lab.crok.us.com/ingest (Tunnel crok-mail-lab,
//   Access app crok-mail-lab, Service Auth with token crok-vercel-mail) -> ingest 127.0.0.1:8025 -> Stalwart :25.
// Var (wrangler.toml [vars], not secret): INGEST_URL = "https://mail-in-lab.crok.us.com/ingest"
// Secrets (wrangler secret put, values from the mail container; never commit them):
//   CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET   (/root/crok-credentials/cf-access-service-token)
//   INGEST_KEY                                      (/root/crok-credentials/ingest-key)
const DEFAULT_INGEST_URL = "https://mail-in-lab.crok.us.com/ingest";

export default {
  async email(message, env) {
    if (!env.CF_ACCESS_CLIENT_ID || !env.CF_ACCESS_CLIENT_SECRET || !env.INGEST_KEY) {
      // Misconfigured: temporary failure so senders retry instead of bouncing.
      throw new Error("crok-mail-inbound: missing Worker secrets");
    }
    const raw = await new Response(message.raw).arrayBuffer();
    const res = await fetch(env.INGEST_URL || DEFAULT_INGEST_URL, {
      method: "POST",
      // A bad/missing service token makes Access answer 302 to a login page; never follow it (it would look like 200).
      redirect: "manual",
      headers: {
        "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID,
        "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET,
        "X-Crok-Ingest-Key": env.INGEST_KEY,
        "X-Mail-From": message.from,
        "X-Rcpt-To": message.to,
        "content-type": "message/rfc822",
      },
      body: raw,
    });
    if (res.status === 550 || res.status === 400) message.setReject("No such mailbox here");
    // Anything else that is not 2xx (incl. Access 302/403, ingest 401/5xx) throws -> Cloudflare returns a
    // temporary error and the sender retries.
    else if (!(res.status >= 200 && res.status < 300)) throw new Error(`crok-mail-inbound: ingest failed ${res.status}`);
  },
};
