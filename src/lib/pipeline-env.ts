/**
 * Metrics environment. Values stay on the server. Empty and CHANGE_ME count as unset.
 */
import { isConfigured } from "../../scripts/config-registry.mjs";
import { parsePveConfig, type PinnedHost } from "./pipeline-core.ts";

export type MetricsEnv = {
  pve:
    | { ok: true; hosts: PinnedHost[]; tokenId: string; tokenSecret: string }
    | { ok: false; reason: "missing" };
  backupDir: string;
  peerUrl: string;
  peerToken: string;
  peerFingerprint: string;
  /** Shared HMAC for the Forgejo live webhook. Empty when unset. Never log this. */
  webhookSecret: string;
  /** Read-only Forgejo token for Pipeline timings and the Live check list. Empty when unset. Never log this. */
  forgejoReadToken: string;
  /**
   * Optional second Forgejo token, scope read:organization, for the organization runner list only
   * (GET /orgs/{owner}/actions/runners). Empty means the runner list is read with forgejoReadToken
   * from the repository path. Never log this.
   */
  forgejoRunnerToken: string;
  /** Optional SHA-256 pin for a self-signed Forgejo certificate. */
  forgejoTlsFingerprint: string;
  /** CROK_FORGEJO_URL, origin only. Empty means the default Forgejo host. */
  forgejoUrl: string;
  /** owner/name. Empty means crok/CROK. */
  forgejoRepo: string;
  /** CROK_PIPELINE_RUNNER_MAP, name=where pairs. Empty means the built-in map. Not a secret. */
  runnerMap: string;
  /** Machine bearer for POST /api/deploy-events (deb build and staging check events). Empty means the route is off (404). Never log this. */
  deployEventToken: string;
  /** Shared HMAC for the runner status feed pushed from the Forgejo container. Empty means the endpoint is off. Never log this. */
  runnerStatusSecret: string;
};

export function readMetricsEnv(env: NodeJS.ProcessEnv = process.env): MetricsEnv {
  const tokenId = isConfigured(env.CROK_PVE_TOKEN_ID) ? String(env.CROK_PVE_TOKEN_ID).trim() : "";
  const tokenSecret = isConfigured(env.CROK_PVE_TOKEN_SECRET)
    ? String(env.CROK_PVE_TOKEN_SECRET).trim()
    : "";
  const hosts = isConfigured(env.CROK_PVE_HOSTS) ? String(env.CROK_PVE_HOSTS).trim() : "";
  const fingerprints = isConfigured(env.CROK_PVE_TLS_FINGERPRINTS)
    ? String(env.CROK_PVE_TLS_FINGERPRINTS).trim()
    : "";
  return {
    pve: parsePveConfig({ hosts, tokenId, tokenSecret, fingerprints }),
    backupDir: isConfigured(env.CROK_BACKUP_DIR) ? String(env.CROK_BACKUP_DIR).trim() : "",
    peerUrl: isConfigured(env.CROK_PIPELINE_PEER_URL) ? String(env.CROK_PIPELINE_PEER_URL).trim() : "",
    peerToken: isConfigured(env.CROK_PIPELINE_PEER_TOKEN)
      ? String(env.CROK_PIPELINE_PEER_TOKEN).trim()
      : "",
    peerFingerprint: isConfigured(env.CROK_PIPELINE_PEER_TLS_FINGERPRINT)
      ? String(env.CROK_PIPELINE_PEER_TLS_FINGERPRINT).trim()
      : "",
    webhookSecret: isConfigured(env.CROK_FORGEJO_WEBHOOK_SECRET)
      ? String(env.CROK_FORGEJO_WEBHOOK_SECRET).trim()
      : "",
    forgejoReadToken: isConfigured(env.CROK_FORGEJO_READ_TOKEN)
      ? String(env.CROK_FORGEJO_READ_TOKEN).trim()
      : "",
    forgejoRunnerToken: isConfigured(env.CROK_FORGEJO_RUNNER_TOKEN)
      ? String(env.CROK_FORGEJO_RUNNER_TOKEN).trim()
      : "",
    forgejoTlsFingerprint: isConfigured(env.CROK_FORGEJO_TLS_FINGERPRINT)
      ? String(env.CROK_FORGEJO_TLS_FINGERPRINT).trim()
      : "",
    forgejoUrl: isConfigured(env.CROK_FORGEJO_URL) ? String(env.CROK_FORGEJO_URL).trim() : "",
    forgejoRepo: isConfigured(env.CROK_FORGEJO_REPO) ? String(env.CROK_FORGEJO_REPO).trim() : "",
    runnerMap: isConfigured(env.CROK_PIPELINE_RUNNER_MAP) ? String(env.CROK_PIPELINE_RUNNER_MAP).trim() : "",
    deployEventToken: isConfigured(env.CROK_DEPLOY_EVENT_TOKEN)
      ? String(env.CROK_DEPLOY_EVENT_TOKEN).trim()
      : "",
    runnerStatusSecret: isConfigured(env.CROK_RUNNER_STATUS_SECRET) ? String(env.CROK_RUNNER_STATUS_SECRET).trim() : "",
  };
}
