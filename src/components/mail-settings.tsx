import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Circle, Cloud, ExternalLink, KeyRound, Mail, Power, Server } from "lucide-react";
import { useState, type ReactNode } from "react";
import { RELAY_KINDS, RELAY_LABEL, normalizeRelay, relayDnsRecords, stalwartRelaySnippet, type DnsRecord, type RelayKind } from "@/lib/mail/relay";
import { cn } from "@/lib/cn";
import { isMailOffNetwork, MAIL_HOME_ONLY_TEXT, MAIL_HOME_ONLY_TITLE, mailCall } from "@/lib/mail-network-core";
import {
  getMailSettings,
  previewBridgeCertificate,
  repinBridgeCertificate,
  saveMailSettings,
  verifyMailDomain,
  type MailSettingsView,
} from "@/lib/mail";
import { StepConfirm } from "@/components/step-confirm";
import { MODE_LABEL, MODE_READY, type MailMode } from "@/lib/mail/settings-core";
import { PasswordInput } from "@/components/password-input";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { PHONE_TAPS } from "@/lib/tap";
import { MAIL_PROVIDERS, OTHER_PROVIDER_ID, PROVIDERS_VERIFIED_ON, getProvider, type MailProvider } from "@/lib/mail/providers";

/** S-440 Company mail settings (admin only). Secrets are write-only: never sent back to the browser. */

const field = "mt-1 h-9 w-full rounded-sm border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-primary";
const btn =
  "inline-flex h-9 items-center gap-1 rounded-sm border border-border bg-bg px-3 text-sm text-fg hover:border-border-strong disabled:opacity-40";

const MODE_ICON: Record<MailMode, ReactNode> = {
  off: <Power className="size-4" aria-hidden />,
  imap: <Server className="size-4" aria-hidden />,
  microsoft365: <Mail className="size-4" aria-hidden />,
  google: <Mail className="size-4" aria-hidden />,
  crok: <Cloud className="size-4" aria-hidden />,
  app: <KeyRound className="size-4" aria-hidden />,
};
const MODE_HINT: Record<MailMode, string> = {
  off: "No mail in CROK. ME > Inbox stays hidden.",
  imap: "Keep your current mail host. Works with most providers (cPanel, Fastmail, Zoho, IONOS, GoDaddy, Exchange with IMAP on).",
  microsoft365: "Sign in with Microsoft. Needs an Entra ID app registration.",
  google: "Sign in with Google. Needs a Google Cloud OAuth client.",
  crok: "CROK hosts your mailboxes on its own servers, on a CROK subdomain or your own domain.",
  app: "Your company uses a provider CROK can't read (like Tuta), or keeps Proton link-out only. CROK links out to it.",
};

/** UI choice: a real mode, or the "Bring your own provider" card (saves as imap or app). */
type Choice = MailMode | "byop";
const BYOP_LABEL = "Bring your own provider";
const BYOP_HINT = "Pick a secure provider (Proton, Tuta, Zoho, Fastmail, mailbox.org…). CROK fills in the server settings for you.";

function initialChoice(v: MailSettingsView): { choice: Choice; providerId: string } {
  const s = v.settings;
  if (s.mode === "app") return { choice: "byop", providerId: s.config.provider };
  if (s.mode === "imap" && s.config.provider && s.config.provider !== OTHER_PROVIDER_ID) return { choice: "byop", providerId: s.config.provider };
  return { choice: s.mode, providerId: "" };
}

type Form = Record<string, string>;

function initialForm(v: MailSettingsView): Form {
  const s = v.settings;
  const f: Form = {
    imapHost: "",
    imapPort: "993",
    imapSecurity: "tls",
    smtpHost: "",
    smtpPort: "465",
    smtpSecurity: "tls",
    domain: "",
    loginWith: "email",
    tenantId: "",
    clientId: "",
    api: "graph",
    addressScheme: "first.last",
    quotaGb: "10",
    seats: "10",
    relay: "brevo",
    relayUser: "",
    sesRegion: "us-east-1",
    relayHost: "",
    relayPort: "587",
    vpsIp: "",
    provider: "",
    addresses: "",
  };
  if (s.mode !== "off")
    for (const [k, val] of Object.entries(s.config)) {
      // The Bridge certificate pin is set by the server only (save and Re-pin), never sent back from the form.
      if (k === "tlsPin" || k === "tlsRepin") continue;
      if (k === "relay") {
        if (!val) f.relay = "none";
        else for (const [rk, rv] of Object.entries(val as Record<string, unknown>)) if (rv !== undefined) f[rk] = String(rv);
      } else if (Array.isArray(val)) f[k] = val.join("\n");
      else f[k] = String(val);
    }
  return f;
}

function mailErrorText(error: unknown): string {
  if (isMailOffNetwork(error)) return `${MAIL_HOME_ONLY_TITLE}. ${MAIL_HOME_ONLY_TEXT}`;
  return error instanceof Error ? error.message : "Mail request failed.";
}

export function MailSettingsPage() {
  const q = useQuery({ queryKey: ["mail", "settings"], queryFn: () => mailCall(getMailSettings()), retry: false });
  return (
    <div className={PHONE_TAPS} data-testid="mail-settings">
      <h1 className="font-display text-3xl font-semibold tracking-tight">Company mail</h1>
      <p className="mt-1 text-sm text-muted">How everyone in your company gets mail in ME &gt; Inbox. Admins only.</p>
      <div className="mt-4">
        {q.isLoading ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : q.isError ? (
          isMailOffNetwork(q.error) ? (
            <div data-testid="mail-home-only" role="status" className="max-w-xl rounded-md border border-border bg-raised p-4 text-sm">
              <p className="font-medium">{MAIL_HOME_ONLY_TITLE}</p>
              <p className="mt-1 text-muted">{MAIL_HOME_ONLY_TEXT}</p>
            </div>
          ) : (
            <p className="text-sm text-danger" role="alert">
              {(q.error as Error).message}
            </p>
          )
        ) : q.data && !q.data.enabled ? (
          <p className="rounded-md border border-border bg-raised p-4 text-sm">CROK Mail is not switched on for this install yet.</p>
        ) : q.data ? (
          <SettingsForm view={q.data} />
        ) : null}
      </div>
    </div>
  );
}

function SettingsForm({ view }: { view: MailSettingsView }) {
  const qc = useQueryClient();
  const init = initialChoice(view);
  const initForm = initialForm(view);
  const [choice, setChoice] = useState<Choice>(init.choice);
  const [providerId, setProviderId] = useState(init.providerId);
  const provider = getProvider(providerId);
  // Proton via Bridge connects over IMAP; "link-out only" keeps the old link-to-Proton behaviour as a fallback.
  const [linkOnly, setLinkOnly] = useState(view.settings.mode === "app");
  const mode: MailMode = choice === "byop" ? (provider?.access === "app" || (provider?.bridge && linkOnly) ? "app" : "imap") : choice;
  const [f, setF] = useState<Form>(initForm);
  const [clientSecret, setClientSecret] = useState("");
  const [relaySecret, setRelaySecret] = useState("");
  const currentSnap = () => JSON.stringify({ choice, providerId, linkOnly, f, clientSecret, relaySecret });
  const [baseline, setBaseline] = useState(() =>
    JSON.stringify({ choice: init.choice, providerId: init.providerId, linkOnly: view.settings.mode === "app", f: initForm, clientSecret: "", relaySecret: "" }),
  );
  const dirty = currentSnap() !== baseline;
  const pickProvider = (id: string) => {
    setProviderId(id);
    setLinkOnly(false);
    const p = getProvider(id);
    if (p?.imap && p.smtp)
      setF({
        ...f,
        imapHost: p.imap.host,
        imapPort: String(p.imap.port),
        imapSecurity: p.imap.security,
        // Bridge runs on a server on your network: default the outgoing host to the same machine.
        smtpHost: p.bridge ? p.imap.host : p.smtp.host,
        smtpPort: String(p.smtp.port),
        smtpSecurity: p.smtp.security,
        loginWith: "email",
      });
  };
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const setImapHost = (e: { target: { value: string } }) => {
    const v = e.target.value;
    // For a Bridge server, keep the outgoing host in step unless it was set to something else.
    if (provider?.bridge && (!f.smtpHost || f.smtpHost === f.imapHost)) setF({ ...f, imapHost: v, smtpHost: v });
    else setF({ ...f, imapHost: v });
  };

  const save = useMutation({
    mutationFn: () => {
      const pick = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, f[k]]));
      const config =
        mode === "imap"
          ? {
              ...pick(["imapHost", "imapSecurity", "smtpHost", "smtpSecurity", "domain", "loginWith"]),
              imapPort: Number(f.imapPort),
              smtpPort: Number(f.smtpPort),
              provider: choice === "byop" ? providerId : "",
            }
          : mode === "app"
            ? { provider: providerId, domain: f.domain, addresses: f.addresses }
          : mode === "microsoft365"
            ? pick(["tenantId", "clientId", "domain", "api"])
            : mode === "google"
              ? pick(["clientId", "domain"])
              : mode === "crok"
                ? {
                    ...pick(["domain", "addressScheme", "relay", "relayUser", "sesRegion", "relayHost", "vpsIp"]),
                    quotaGb: Number(f.quotaGb),
                    seats: Number(f.seats),
                    relayPort: Number(f.relayPort),
                  }
                : {};
      const secrets = { ...(clientSecret ? { clientSecret } : {}), ...(relaySecret && mode === "crok" ? { relaySecret } : {}) };
      return mailCall(saveMailSettings({ data: { mode, config, secrets: Object.keys(secrets).length ? secrets : undefined } }));
    },
    onSuccess: () => {
      setClientSecret("");
      setRelaySecret("");
      setBaseline(JSON.stringify({ choice, providerId, f, clientSecret: "", relaySecret: "" }));
      void qc.invalidateQueries({ queryKey: ["mail"] });
    },
  });
  const verify = useMutation({ mutationFn: () => mailCall(verifyMailDomain()), onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }) });

  const modes: Choice[] = ["off", "imap", "byop", "microsoft365", "google", ...(view.hostedAvailable ? (["crok"] as Choice[]) : [])];
  const changing = view.settings.mode !== "off" && mode !== view.settings.mode;

  return (
    <form
      className="flex max-h-[calc(100dvh-var(--app-header,6rem)-8rem)] min-h-[16rem] max-w-4xl flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || save.isPending) return;
        save.mutate();
      }}
    >
      <StickySaveBar
        edge="inline"
        dirty={dirty}
        pending={save.isPending}
        error={save.isError ? mailErrorText(save.error) : null}
        extra={!dirty && save.isSuccess ? <span className="text-xs text-ok" role="status">Saved</span> : null}
        onSave={() => save.mutate()}
        onDiscard={() => {
          const back = JSON.parse(baseline) as { choice: Choice; providerId: string; linkOnly: boolean; f: Form; clientSecret: string; relaySecret: string };
          setChoice(back.choice);
          setProviderId(back.providerId);
          setLinkOnly(back.linkOnly);
          setF(back.f);
          setClientSecret(back.clientSecret);
          setRelaySecret(back.relaySecret);
        }}
      />
      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto pr-1">
      <fieldset className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <legend className="sr-only">Mail provider</legend>
        {modes.map((m) => (
          <label
            key={m}
            className={cn(
              "flex cursor-pointer gap-2 rounded-md border p-3 text-sm",
              choice === m ? "border-primary bg-raised" : "border-border hover:border-border-strong",
            )}
          >
            <input type="radio" name="mode" value={m} checked={choice === m} onChange={() => setChoice(m)} className="sr-only" />
            {choice === m ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />}
            <span>
              <span className="flex items-center gap-1.5 font-medium">
                {m === "byop" ? <KeyRound className="size-4" aria-hidden /> : MODE_ICON[m]} {m === "byop" ? BYOP_LABEL : MODE_LABEL[m]}
                {m !== "byop" && !MODE_READY[m] ? <span className="rounded-full bg-raised px-1.5 text-[10px] uppercase tracking-wide text-muted">Coming soon</span> : null}
              </span>
              <span className="mt-0.5 block text-xs text-muted">{m === "byop" ? BYOP_HINT : MODE_HINT[m]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {choice === "byop" ? <ProviderPicker providerId={providerId} onPick={pickProvider} /> : null}

      {choice === "byop" && provider?.bridge ? (
        <fieldset className="grid gap-2 rounded-md border border-border p-4 sm:grid-cols-2" aria-label="How CROK uses Proton Mail" data-testid="proton-access">
          <legend className="sr-only">How CROK uses Proton Mail</legend>
          {(
            [
              [false, "Connect via Proton Mail Bridge", "CROK reads and sends Proton Mail through your self-hosted Bridge server."],
              [true, "Link out only", "CROK doesn't connect. ME > Inbox shows a link to Proton Mail on the web."],
            ] as const
          ).map(([v, label, hint]) => (
            <label
              key={label}
              className={cn("flex cursor-pointer gap-2 rounded-md border p-3 text-sm", linkOnly === v ? "border-primary bg-raised" : "border-border hover:border-border-strong")}
            >
              <input type="radio" name="proton-access" checked={linkOnly === v} onChange={() => setLinkOnly(v)} className="sr-only" />
              {linkOnly === v ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />}
              <span>
                <span className="block font-medium">{label}</span>
                <span className="mt-0.5 block text-xs text-muted">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      {mode === "app" && provider ? (
        <section className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2" aria-label="Provider app" data-testid="byop-app">
          <p className="text-sm sm:col-span-2">
            {provider.bridge
              ? `${provider.name} is set to link out only. People keep using ${provider.name}'s own apps; ME > Inbox shows a note and a link there. To read and send ${provider.name} in CROK, choose "Connect via Proton Mail Bridge" above.`
              : `${provider.name} can't be read by CROK (${provider.caveat ?? "no IMAP access"}). People keep using ${provider.name}'s own apps; ME > Inbox shows a note and a link there.`} CROK's own notices (sign-in links, alerts) still go out through the CROK mail relay (Brevo).
          </p>
          <label className="text-xs text-muted">
            Company email domain (optional)
            <input className={field} value={f.domain} onChange={set("domain")} placeholder="yourcompany.com" />
          </label>
          <label className="text-xs text-muted">
            Company mailbox addresses (shown in Inbox)
            <textarea className={cn(field, "h-20 py-1")} value={f.addresses} onChange={set("addresses")} placeholder={"office@yourcompany.com\nbilling@yourcompany.com"} />
          </label>
        </section>
      ) : null}

      {mode === "imap" && (choice !== "byop" || provider) ? (
        <section className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2" aria-label="IMAP and SMTP">
          {choice === "byop" && provider?.bridge ? (
            <p className="text-xs text-muted sm:col-span-2" data-testid="bridge-hint">
              {provider.caveat} Bridge uses its own self-signed certificate; CROK accepts it for this Proton Mail Bridge connection only.{
                " "
              }
              {provider.webAppUrl ? (
                <a className="text-primary underline" href={provider.webAppUrl} target="_blank" rel="noopener noreferrer">
                  Open {provider.name} on the web
                </a>
              ) : null}
            </p>
          ) : null}
          <label className="text-xs text-muted">
            {choice === "byop" && provider?.bridge ? "Bridge server (IMAP)" : "Incoming (IMAP) server"}
            <input
              className={field}
              value={f.imapHost}
              onChange={setImapHost}
              placeholder={choice === "byop" && provider?.bridge ? "198.51.100.20 or bridge-server" : "imap.yourhost.com"}
            />
            {choice === "byop" && provider?.bridge ? (
              <span className="mt-1 block text-[11px]">LAN IP address or host name of the server running Proton Mail Bridge.</span>
            ) : null}
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-muted">
              Port
              <input className={field} inputMode="numeric" value={f.imapPort} onChange={set("imapPort")} />
            </label>
            <label className="text-xs text-muted">
              Security
              <select className={field} value={f.imapSecurity} onChange={set("imapSecurity")}>
                <option value="tls">SSL/TLS</option>
                <option value="starttls">STARTTLS</option>
              </select>
            </label>
          </div>
          <label className="text-xs text-muted">
            {choice === "byop" && provider?.bridge ? "Bridge server (SMTP)" : "Outgoing (SMTP) server"}
            <input
              className={field}
              value={f.smtpHost}
              onChange={set("smtpHost")}
              placeholder={choice === "byop" && provider?.bridge ? "same as the IMAP server" : "smtp.yourhost.com"}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-muted">
              Port
              <input className={field} inputMode="numeric" value={f.smtpPort} onChange={set("smtpPort")} />
            </label>
            <label className="text-xs text-muted">
              Security
              <select className={field} value={f.smtpSecurity} onChange={set("smtpSecurity")}>
                <option value="tls">SSL/TLS</option>
                <option value="starttls">STARTTLS</option>
              </select>
            </label>
          </div>
          <label className="text-xs text-muted">
            Company email domain (optional)
            <input className={field} value={f.domain} onChange={set("domain")} placeholder="yourcompany.com" />
            <span className="mt-1 block text-[11px]">If set, people can only connect addresses at this domain.</span>
          </label>
          <label className="text-xs text-muted">
            People sign in with
            <select className={field} value={f.loginWith} onChange={set("loginWith")}>
              <option value="email">Their email address</option>
              <option value="custom">A separate username</option>
            </select>
          </label>
          <p className="text-xs text-muted sm:col-span-2">
            {choice === "byop" && provider?.bridge
              ? "Each person connects their own Proton mailbox under ME > Inbox with their Proton address and the Bridge password from `info` in the Bridge CLI, not their Proton account password. CROK stores it encrypted and only ever uses it for that person."
              : "Each person connects their own mailbox under ME > Inbox with their password or an app password. CROK stores it encrypted and only ever uses it for that person."}
          </p>
          {choice === "byop" && provider?.bridge ? <BridgePinPanel view={view} /> : null}
        </section>
      ) : null}

      {mode === "microsoft365" || mode === "google" ? (
        <section className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2" aria-label="OAuth app">
          {mode === "microsoft365" ? (
            <>
              <label className="text-xs text-muted">
                Directory (tenant) ID
                <input className={field} value={f.tenantId} onChange={set("tenantId")} placeholder="00000000-0000-0000-0000-000000000000" />
              </label>
              <label className="text-xs text-muted">
                Application (client) ID
                <input className={field} value={f.clientId} onChange={set("clientId")} />
              </label>
              <p className="self-end pb-2 text-xs text-muted">
                Tenant: your Directory ID (only your organization can connect) or <code>organizations</code> for a multi-tenant CROK app.
              </p>
            </>
          ) : (
            <label className="text-xs text-muted">
              OAuth client ID
              <input className={field} value={f.clientId} onChange={set("clientId")} placeholder="1234-abc.apps.googleusercontent.com" />
            </label>
          )}
          <PasswordInput
            id="mail-client-secret"
            label="Client secret"
            autoComplete="off"
            maxLength={512}
            value={clientSecret}
            onChange={setClientSecret}
            placeholder={view.settings.mode === mode && "hasClientSecret" in view.settings && view.settings.hasClientSecret ? "Saved (leave blank to keep)" : ""}
          />
          <label className="text-xs text-muted">
            Company email domain
            <input className={field} value={f.domain} onChange={set("domain")} placeholder="yourcompany.com" />
          </label>
          <div className="rounded-sm bg-raised p-3 text-xs text-muted sm:col-span-2">
            {mode === "microsoft365" ? (
              <>
                <p className="font-medium text-fg">Live: each person clicks “Sign in with Microsoft” in ME &gt; Inbox.</p>
                <p className="mt-1">
                  Register an app in Entra ID with the Web redirect URI{" "}
                  <code>https://&lt;your CROK&gt;/api/mail-oauth/microsoft/callback</code>, delegated
                  Microsoft Graph permissions offline_access, User.Read, Mail.ReadWrite and Mail.Send, a client secret, then “Grant admin consent”.
                  Only addresses @{f.domain || "your domain"} can connect.
                </p>
              </>
            ) : (
              <>
                <p className="font-medium text-fg">Coming soon: settings are saved, but sign-in is not live yet.</p>
                <p className="mt-1">
                  Create a Web OAuth client with redirect <code>https://&lt;your CROK&gt;/api/mail-oauth/google/callback</code> and an Internal consent screen
                  (Workspace only). Gmail&apos;s mail scope is restricted: a public app needs Google&apos;s paid security review.
                </p>
                <p className="mt-1">Until then, the IMAP / SMTP option works if your admin allows app passwords.</p>
              </>
            )}
          </div>
        </section>
      ) : null}

      {mode === "crok" ? (
        <section className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2" aria-label="CROK-hosted mail">
          <label className="text-xs text-muted sm:col-span-2">
            Mail domain
            <input className={field} value={f.domain} onChange={set("domain")} placeholder={`yourco.${view.hostedBase}  or  yourcompany.com`} />
            <span className="mt-1 block text-[11px]">
              A free <b>yourco.{view.hostedBase}</b> subdomain works right away. Your own domain needs the DNS records below.
            </span>
          </label>
          <label className="text-xs text-muted">
            Addresses look like
            <select className={field} value={f.addressScheme} onChange={set("addressScheme")}>
              <option value="first.last">first.last@</option>
              <option value="username">username@ (from their CROK sign-in)</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-muted">
              Mailboxes
              <input className={field} inputMode="numeric" value={f.seats} onChange={set("seats")} />
            </label>
            <label className="text-xs text-muted">
              GB each
              <input className={field} inputMode="numeric" value={f.quotaGb} onChange={set("quotaGb")} />
            </label>
          </div>
          <RelayFields
            f={f}
            set={set}
            field={field}
            relaySecret={relaySecret}
            setRelaySecret={setRelaySecret}
            hasSecret={view.settings.mode === "crok" && view.settings.hasRelaySecret && view.settings.config.relay?.relay === f.relay}
          />
          {view.settings.mode === "crok" && view.settings.config.domain === f.domain ? (
            <DomainChecklist view={view} onVerify={() => verify.mutate()} verifying={verify.isPending} result={verify.data?.verified} />
          ) : null}
        </section>
      ) : null}

      {changing ? (
        <p className="text-xs text-danger" role="alert">
          Changing the provider disconnects every person&apos;s mailbox in CROK. Their mail on the old provider is not deleted.
        </p>
      ) : null}
      <Link to="/me/inbox" className="text-sm text-muted underline-offset-2 hover:underline">
        Back to Inbox
      </Link>
      </div>
    </form>
  );
}

function RelayFields(p: {
  f: Form;
  set: (k: string) => (e: { target: { value: string } }) => void;
  field: string;
  relaySecret: string;
  setRelaySecret: (v: string) => void;
  hasSecret: boolean;
}) {
  const { f, set, field } = p;
  const kind = f.relay as RelayKind | "none";
  let preview: { dns: DnsRecord[]; snippet: string } | null = null;
  if (kind !== "none" && f.domain) {
    try {
      const r = normalizeRelay({ ...f, relayPort: Number(f.relayPort), relayUser: f.relayUser || "<login>" });
      preview = { dns: relayDnsRecords(f.domain, r), snippet: stalwartRelaySnippet(f.domain, r) };
    } catch {
      preview = null;
    }
  }
  return (
    <fieldset className="grid gap-3 rounded-md border border-border p-3 sm:col-span-2 sm:grid-cols-2" data-testid="relay-settings">
      <legend className="px-1 text-xs font-medium text-fg">Outgoing mail relay</legend>
      <p className="text-[11px] text-muted sm:col-span-2">
        CROK&apos;s mail server hands outgoing mail to a relay so it reaches Gmail and Outlook inboxes. The SMTP key is stored encrypted and is never shown again.
      </p>
      <label className="text-xs text-muted">
        Relay
        <select className={field} value={f.relay} onChange={set("relay")}>
          {RELAY_KINDS.map((k) => (
            <option key={k} value={k}>
              {RELAY_LABEL[k]}
            </option>
          ))}
          <option value="none">None yet (receive only)</option>
        </select>
      </label>
      {kind === "ses" ? (
        <label className="text-xs text-muted">
          SES region
          <input className={field} value={f.sesRegion} onChange={set("sesRegion")} placeholder="us-east-1" />
        </label>
      ) : null}
      {kind === "vps" ? (
        <>
          <label className="text-xs text-muted">
            Cloud mail server hostname
            <input className={field} value={f.relayHost} onChange={set("relayHost")} placeholder="relay.crok.us.com" />
          </label>
          <label className="text-xs text-muted">
            Its public IPv4 (for SPF)
            <input className={field} value={f.vpsIp} onChange={set("vpsIp")} placeholder="203.0.113.10" />
          </label>
          <label className="text-xs text-muted">
            Port
            <select className={field} value={f.relayPort} onChange={set("relayPort")}>
              <option value="587">587 (STARTTLS)</option>
              <option value="465">465 (TLS)</option>
              <option value="2525">2525 (STARTTLS)</option>
            </select>
          </label>
        </>
      ) : null}
      {kind !== "none" ? (
        <>
          <label className="text-xs text-muted">
            SMTP login
            <input className={field} value={f.relayUser} onChange={set("relayUser")} placeholder={kind === "brevo" ? "the login shown in Brevo > SMTP & API" : kind === "ses" ? "SES SMTP user name (AKIA…)" : "relay user"} />
          </label>
          <PasswordInput
            id="mail-relay-secret"
            label="SMTP key / password"
            autoComplete="off"
            maxLength={512}
            value={p.relaySecret}
            onChange={p.setRelaySecret}
            placeholder={p.hasSecret ? "Saved (leave blank to keep)" : ""}
          />
        </>
      ) : null}
      {preview ? (
        <details className="text-xs text-muted sm:col-span-2" data-testid="relay-dns">
          <summary className="cursor-pointer font-medium text-fg">DNS records for {f.domain} and the Stalwart route</summary>
          <table className="mt-2 w-full text-left font-mono text-[11px]">
            <tbody>
              {preview.dns.map((r, i) => (
                <tr key={i} className="border-t border-border align-top">
                  <td className="py-1 pr-2">{r.type}</td>
                  <td className="py-1 pr-2 break-all">{r.name}</td>
                  <td className="py-1 pr-2 break-all">{r.value}</td>
                  <td className="py-1 font-sans">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <pre className="mt-2 overflow-x-auto rounded-sm bg-bg p-2 text-[11px]">{preview.snippet}</pre>
          <p className="mt-1">Your CROK operator applies the route in the mail server (the key is pasted there, not shown here).</p>
        </details>
      ) : null}
    </fieldset>
  );
}

function DomainChecklist(props: { view: MailSettingsView; onVerify: () => void; verifying: boolean; result?: boolean }) {
  const s = props.view.settings;
  if (s.mode !== "crok") return null;
  const d = s.config.domain;
  const ds = s.domainStatus;
  return (
    <div className="rounded-sm bg-raised p-3 text-xs sm:col-span-2" data-testid="domain-checklist">
      <p className="flex items-center gap-1.5 font-medium">
        {ds.verified ? <CheckCircle2 className="size-4 text-primary" aria-hidden /> : <Circle className="size-4 text-muted" aria-hidden />}
        {ds.verified ? `${d} is ready` : `${d}: add these DNS records`}
        <span className="ml-auto text-muted">
          {props.view.hostedUsed ?? 0} of {s.config.seats} mailboxes used
        </span>
      </p>
      {ds.crokSubdomain ? (
        <p className="mt-1 text-muted">CROK manages DNS for {props.view.hostedBase} subdomains. Nothing for you to do.</p>
      ) : (
        <>
          <table className="mt-2 w-full table-fixed text-left">
            <thead className="text-muted">
              <tr>
                <th className="w-20">Type</th>
                <th className="w-48">Name</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody className="font-mono text-[11px] [&_td]:break-all [&_td]:py-0.5">
              <tr><td>TXT</td><td>_crok-verify.{d}</td><td>{ds.token}</td></tr>
              <tr><td>MX</td><td>{d}</td><td>10 mx.{props.view.hostedBase}.</td></tr>
              <tr><td>TXT</td><td>{d}</td><td>v=spf1 include:_spf.{props.view.hostedBase} -all</td></tr>
              <tr><td>CNAME</td><td>crok._domainkey.{d}</td><td>{d.replace(/\./g, "-")}._dkim.{props.view.hostedBase}.</td></tr>
              <tr><td>TXT</td><td>_dmarc.{d}</td><td>v=DMARC1; p=none; rua=mailto:dmarc@{props.view.hostedBase}</td></tr>
            </tbody>
          </table>
          <p className="mt-2 text-muted">Add the TXT verification first. The mail records go in when CROK confirms your cut-over date, so mail does not bounce in between.</p>
          {!ds.verified ? (
            <button type="button" className={cn(btn, "mt-2 h-8 text-xs")} onClick={props.onVerify} disabled={props.verifying}>
              {props.verifying ? "Checking…" : "Check verification"}
            </button>
          ) : null}
          {props.result === false ? <p className="mt-1 text-danger">Not found yet. DNS can take up to an hour.</p> : null}
        </>
      )}
    </div>
  );
}

function ProviderPicker({ providerId, onPick }: { providerId: string; onPick: (id: string) => void }) {
  const p = getProvider(providerId);
  return (
    <section className="grid gap-3 rounded-md border border-border p-4" aria-label="Provider" data-testid="byop-picker">
      <label className="text-xs text-muted">
        Provider
        <select className={field} value={providerId} onChange={(e) => onPick(e.target.value)} data-testid="byop-provider">
          <option value="">Choose a provider…</option>
          {MAIL_PROVIDERS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.freeTier.available ? " (free tier)" : ""}
              {m.access === "app" ? " - use their app" : m.bridge ? " - via Proton Mail Bridge" : ""}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-[11px]">
          Another host with IMAP/SMTP? Pick "Existing mail (IMAP / SMTP)" above. Provider details checked {PROVIDERS_VERIFIED_ON}; plans change, so confirm on their site.
        </span>
      </label>
      {p ? <ProviderFacts p={p} /> : null}
    </section>
  );
}

function ProviderFacts({ p }: { p: MailProvider }) {
  return (
    <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[10rem_1fr]" data-testid="byop-facts">
      <dt className="text-muted">Free tier</dt>
      <dd>{p.freeTier.available ? `Yes: ${p.freeTier.limits}` : p.freeTier.limits}</dd>
      <dt className="text-muted">Your own domain</dt>
      <dd>{p.customDomain}</dd>
      <dt className="text-muted">CROK Inbox</dt>
      <dd>{p.bridge ? `Works via Proton Mail Bridge. ${p.loginNote}` : p.access === "imap" ? `Works over IMAP/SMTP. ${p.loginNote}` : `Not possible. ${p.caveat ?? ""}`}</dd>
      {p.access === "imap" && p.caveat ? (
        <>
          <dt className="text-muted">Note</dt>
          <dd>{p.caveat}</dd>
        </>
      ) : null}
      <dt className="text-muted">Security</dt>
      <dd>{p.encryption}</dd>
      <dt className="text-muted">Sign up</dt>
      <dd>
        <a className="inline-flex items-center gap-1 text-primary underline" href={p.signupUrl} target="_blank" rel="noopener noreferrer">
          {p.name} plans <ExternalLink className="size-3" aria-hidden />
        </a>
      </dd>
    </dl>
  );
}

/**
 * Proton Mail Bridge certificate pin. CROK pins Bridge's certificate when the
 * settings are first saved, and refuses any other certificate afterwards, so
 * a look-alike server on the network never gets anyone's Bridge password.
 * Re-pin reads what Bridge presents now, shows it, and needs a step-up.
 */
function BridgePinPanel({ view }: { view: MailSettingsView }) {
  const qc = useQueryClient();
  const s = view.settings;
  const saved = s.mode === "imap" && !!s.config.provider ? s.config : null;
  const [review, setReview] = useState<{ imap: string; smtp: string } | null>(null);
  const preview = useMutation({
    mutationFn: () => mailCall(previewBridgeCertificate()),
    onSuccess: (r) => setReview(r.presented),
  });
  const repin = useMutation({
    mutationFn: (v: { grantId: string; imap: string; smtp: string }) => mailCall(repinBridgeCertificate({ data: v })),
    onSuccess: () => {
      setReview(null);
      void qc.invalidateQueries({ queryKey: ["mail"] });
    },
  });
  const fp = "break-all font-mono text-[11px] text-fg";
  return (
    <div className="grid gap-2 rounded-sm border border-border bg-raised p-3 text-xs text-muted sm:col-span-2" data-testid="bridge-pin">
      <p className="font-medium text-fg">Bridge certificate pin</p>
      {saved?.tlsPin ? (
        <>
          <p>
            CROK only talks to the Bridge that shows this certificate. Any other certificate is refused before a password is sent. Pinned{" "}
            {new Date(saved.tlsPin.pinnedAt).toLocaleString()}.
          </p>
          <p>
            IMAP SHA-256: <span className={fp}>{saved.tlsPin.imap.sha256}</span>
          </p>
          <p>
            SMTP SHA-256: <span className={fp}>{saved.tlsPin.smtp.sha256}</span>
          </p>
        </>
      ) : saved?.tlsRepin ? (
        <p className="text-danger">The Bridge address changed, so the old pin was cleared. Mail stays off until you re-pin the certificate.</p>
      ) : saved ? (
        <p className="text-danger">Not pinned yet. Save these settings to pin the certificate Bridge presents now.</p>
      ) : (
        <p>Saving these settings pins the certificate Bridge presents now (trust on first use).</p>
      )}
      {saved ? (
        <div>
          <button type="button" className={btn} disabled={preview.isPending || repin.isPending} onClick={() => preview.mutate()}>
            {preview.isPending ? "Reading Bridge's certificate…" : "Re-pin certificate"}
          </button>
        </div>
      ) : null}
      {preview.error ? (
        <p className="text-danger" role="alert">
          {mailErrorText(preview.error)}
        </p>
      ) : null}
      {repin.error ? (
        <p className="text-danger" role="alert">
          {mailErrorText(repin.error)}
        </p>
      ) : null}
      {review && view.shopId ? (
        <StepConfirm
          title="Pin the certificate Bridge presents now?"
          label="Confirm Bridge certificate re-pin"
          action="mail.repin"
          scope={view.shopId}
          idPrefix="mail-repin"
          busy={repin.isPending}
          confirmLabel="Re-pin certificate"
          pendingLabel="Pinning…"
          onCancel={() => setReview(null)}
          onConfirm={(grantId) => repin.mutate({ grantId, imap: review.imap, smtp: review.smtp })}
        >
          <div className="grid gap-1 text-xs text-muted">
            <p>Compare these with the certificate on the Bridge server before you confirm. If they don&apos;t match, cancel.</p>
            <p>
              IMAP SHA-256: <span className={fp}>{review.imap}</span>
            </p>
            <p>
              SMTP SHA-256: <span className={fp}>{review.smtp}</span>
            </p>
          </div>
        </StepConfirm>
      ) : null}
    </div>
  );
}
