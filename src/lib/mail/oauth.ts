/**
 * OAuth2 scaffolding for Microsoft 365 and Google Workspace mail.
 *
 * STATUS: Microsoft 365 is LIVE through Microsoft Graph. See ms-oauth.server.ts
 * (PKCE, signed state, token exchange/refresh with rotation), adapters/graph.ts,
 * and /api/mail-oauth/microsoft/callback. Step-by-step setup: ops/mail/README.md §0b.
 * Google is still scaffolded: settings save, and ME > Inbox says "coming soon".
 *
 * App registration each company (or CROK, once, as a multi-tenant app) must do:
 *
 * Microsoft 365 (Entra ID > App registrations)
 *   - Redirect URI (Web): https://<crok host>/api/mail-oauth/microsoft/callback
 *   - Delegated permissions: offline_access, User.Read, and EITHER
 *       Graph: Mail.ReadWrite, Mail.Send         (api = "graph", recommended)
 *       IMAP/SMTP: IMAP.AccessAsUser.All, SMTP.Send (api = "imap"; SMTP AUTH must be enabled per mailbox)
 *   - Client secret (or certificate); admin consent for the tenant.
 *   Docs: https://learn.microsoft.com/graph/auth-v2-user
 *         https://learn.microsoft.com/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth
 *
 * Google Workspace (Google Cloud console > APIs & Services)
 *   - OAuth client type "Web application", redirect https://<crok host>/api/mail-oauth/google/callback
 *   - Scope https://mail.google.com/ (IMAP/SMTP XOAUTH2) is a RESTRICTED scope: an "Internal" consent
 *     screen (Workspace org only) avoids Google's security assessment; a public app needs a paid CASA
 *     review. Gmail API scopes (gmail.modify, gmail.send) are restricted too.
 *   Docs: https://developers.google.com/gmail/imap/xoauth2-protocol
 *         https://developers.google.com/identity/protocols/oauth2/web-server
 *
 * TODO(mail-oauth, Google only):
 *   1. Reuse ms-oauth.server.ts's state + pending-verifier pattern for Google's token endpoint
 *   2. GET /api/mail-oauth/google/callback (CROK auth required), seal tokens in mail_user_accounts
 *   3. Reuse ImapAdapter with { user, accessToken } (XOAUTH2 works today in imapflow/nodemailer)
 */

export const MS_SCOPES = {
  graph: ["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send"],
  imap: ["offline_access", "https://outlook.office.com/IMAP.AccessAsUser.All", "https://outlook.office.com/SMTP.Send"],
} as const;
export const GOOGLE_SCOPES = ["https://mail.google.com/", "openid", "email"] as const;

export const OAUTH_IMAP = {
  microsoft365: { imap: { host: "outlook.office365.com", port: 993 }, smtp: { host: "smtp.office365.com", port: 587 } },
  google: { imap: { host: "imap.gmail.com", port: 993 }, smtp: { host: "smtp.gmail.com", port: 465 } },
} as const;

export function microsoftAuthorizeUrl(o: { tenantId: string; clientId: string; redirectUri: string; state: string; codeChallenge: string; api: "graph" | "imap"; loginHint?: string }): string {
  const u = new URL(`https://login.microsoftonline.com/${encodeURIComponent(o.tenantId)}/oauth2/v2.0/authorize`);
  u.searchParams.set("client_id", o.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("response_mode", "query");
  u.searchParams.set("scope", MS_SCOPES[o.api].join(" "));
  u.searchParams.set("state", o.state);
  u.searchParams.set("code_challenge", o.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (o.loginHint) u.searchParams.set("login_hint", o.loginHint);
  return u.toString();
}

export function googleAuthorizeUrl(o: { clientId: string; redirectUri: string; state: string; codeChallenge: string; domain: string; loginHint?: string }): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", o.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("hd", o.domain);
  u.searchParams.set("state", o.state);
  u.searchParams.set("code_challenge", o.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (o.loginHint) u.searchParams.set("login_hint", o.loginHint);
  return u.toString();
}
