import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LookArt } from "@/components/look-art";
import {
  AlertTriangle,
  Archive,
  ChevronLeft,
  Forward,
  Image as ImageIcon,
  Inbox as InboxIcon,
  Mail,
  MailOpen,
  Paperclip,
  PenSquare,
  Reply,
  ReplyAll,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { PasswordInput } from "@/components/password-input";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { isMailOffNetwork, MAIL_HOME_ONLY_TEXT, MAIL_HOME_ONLY_TITLE, mailCall } from "@/lib/mail-network-core";
import {
  connectMailbox,
  disconnectMailbox,
  getAttachment,
  getMailStatus,
  getMessage,
  listMailboxes,
  listMessages,
  MAIL_ATTACH_MAX,
  provisionMailbox,
  sendMessage,
  startMicrosoftSignIn,
  updateMessages,
  type MailStatus,
  type OpenedMessage,
} from "@/lib/mail";
import { uploadMaxLabel } from "@/lib/upload-limit";
import { EMPTY_DRAFT, forwardDraft, replyDraft, type ComposeDraft } from "@/lib/mail/compose";
import type { Mailbox, MessageSummary } from "@/lib/mail/jmap";
import { PHONE_TAPS } from "@/lib/tap";
import { getProvider } from "@/lib/mail/providers";

/** S-430 ME > Inbox: the signed-in user's own CROK mailbox (Stalwart over JMAP). */

const btn =
  "inline-flex h-8 items-center gap-1 rounded-sm border border-border bg-bg px-2.5 text-xs text-fg hover:border-border-strong disabled:opacity-40";
const ROLE_ORDER = ["inbox", "drafts", "sent", "archive", "junk", "trash"];
const ROLE_LABEL: Record<string, string> = {
  inbox: "Inbox",
  drafts: "Drafts",
  sent: "Sent",
  archive: "Archive",
  junk: "Junk",
  trash: "Trash",
};

function sortBoxes(list: Mailbox[]): Mailbox[] {
  const rank = (m: Mailbox) => {
    const i = m.role ? ROLE_ORDER.indexOf(m.role) : -1;
    return i === -1 ? 100 + m.sortOrder : i;
  };
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const same = d.toDateString() === now.toDateString();
  return same
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function who(m: MessageSummary, sentBox: boolean): string {
  const list = sentBox ? m.to : m.from;
  const a = list[0];
  return a ? a.name || a.email : "(no sender)";
}

export function MyInbox() {
  const status = useQuery({ queryKey: ["mail", "status"], queryFn: () => mailCall(getMailStatus()), staleTime: 60_000 });
  // The Microsoft sign-in callback redirects back with ?mail=connected or ?mail_error=…; show it once, then tidy the URL.
  const [signInNote, setSignInNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    const u = new URL(window.location.href);
    const err = u.searchParams.get("mail_error");
    const ok = u.searchParams.get("mail") === "connected";
    if (!err && !ok) return;
    setSignInNote(err ? { ok: false, text: err } : { ok: true, text: "Microsoft 365 mailbox connected." });
    u.searchParams.delete("mail_error");
    u.searchParams.delete("mail");
    window.history.replaceState(null, "", u.pathname + u.search + u.hash);
  }, []);
  return (
    <div data-testid="my-inbox" className={PHONE_TAPS}>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">Inbox</h1>
          <p className="mt-1 text-sm text-muted">
            {status.data?.state === "ready" ? (
              <>
                Your CROK mailbox <span className="font-medium text-fg">{status.data.address}</span>
                {status.data.mode !== "crok" ? <DisconnectButton mode={status.data.mode} /> : null}
              </>
            ) : (
              "Your private CROK mailbox, hosted on our own servers."
            )}
          </p>
        </div>
      </div>
      <div className="mt-4">
        {signInNote ? (
          <p role={signInNote.ok ? "status" : "alert"} className={cn("mb-3 text-sm", signInNote.ok ? "text-ok" : "text-danger")}>
            {signInNote.text}
          </p>
        ) : null}
        {status.isLoading ? (
          <p className="text-sm text-muted">Checking your mailbox…</p>
        ) : status.isError ? (
          isMailOffNetwork(status.error) ? (
            <HomeOnlyNotice />
          ) : (
            <Notice tone="danger" title="Mail could not load">
              {(status.error as Error).message}
            </Notice>
          )
        ) : status.data ? (
          <StatusBody status={status.data} />
        ) : null}
      </div>
    </div>
  );
}

/** A network refusal: calm, not the red failure notice. */
function HomeOnlyNotice() {
  return (
    <div data-testid="mail-home-only">
      <Notice title={MAIL_HOME_ONLY_TITLE}>{MAIL_HOME_ONLY_TEXT}</Notice>
    </div>
  );
}

/** Inline error text for a mail action: the home-only line for a network refusal, else the error's own message. */
function mailErrorText(error: unknown): string {
  if (isMailOffNetwork(error)) return `${MAIL_HOME_ONLY_TITLE}. ${MAIL_HOME_ONLY_TEXT}`;
  return error instanceof Error ? error.message : "Mail request failed.";
}

function Notice({ tone = "info", title, children }: { tone?: "info" | "danger"; title: string; children: ReactNode }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "max-w-xl rounded-md border p-4 text-sm",
        tone === "danger" ? "border-danger/40 bg-danger/10" : "border-border bg-raised",
      )}
    >
      <p className="font-medium">{title}</p>
      <div className="mt-1 text-muted">{children}</div>
    </div>
  );
}

function AdminLink({ isAdmin }: { isAdmin?: boolean }) {
  if (!isAdmin) return null;
  return (
    <Link to="/me/mail-settings" className={cn(btn, "mt-3 h-9 w-fit")}>
      <Settings className="size-3.5" aria-hidden /> Company mail settings
    </Link>
  );
}

const MODE_NAME: Record<string, string> = {
  imap: "your company mail server",
  crok: "CROK-hosted mail",
  microsoft365: "Microsoft 365",
  google: "Google Workspace",
};

function StatusBody({ status }: { status: MailStatus }) {
  if (status.state === "off")
    return (
      <Notice title="CROK Mail is not switched on yet">
        {status.reason === "disabled"
          ? "Your administrator is setting up mail. Your inbox will appear here when it is ready."
          : status.reason}
      </Notice>
    );
  if (status.state === "company-off")
    return (
      <Notice title="Mail is off for your company">
        {status.isAdmin ? "Pick how your company gets mail: your existing mail server, Microsoft 365, Google, or CROK-hosted." : "Your admin has not turned on mail in CROK yet."}
        <AdminLink isAdmin={status.isAdmin} />
      </Notice>
    );
  if (status.state === "coming")
    return (
      <Notice title={`${MODE_NAME[status.mode] ?? status.mode} sign-in is coming soon`}>
        Your company chose {MODE_NAME[status.mode] ?? status.mode}. CROK can't sign in to it directly yet.
        {status.isAdmin ? " Meanwhile, the Existing mail (IMAP / SMTP) option works with most hosts using app passwords." : ""}
        <AdminLink isAdmin={status.isAdmin} />
      </Notice>
    );
  if (status.state === "external") {
    const p = getProvider(status.provider);
    const name = p?.name ?? "your provider";
    return (
      <Notice title={`Your company mail is in ${name}`}>
        <span data-testid="inbox-external">
          CROK can't show {name} mail here{p?.caveat ? `: ${p.caveat}` : "."} Open {name} to read and send mail. CROK's own notices still reach you by email.
        </span>
        {status.addresses.length ? <span className="mt-2 block">Company mailboxes: {status.addresses.join(", ")}</span> : null}
        {p ? (
          <a className={cn(btn, "mt-3 h-9 w-fit")} href={p.webAppUrl ?? p.url} target="_blank" rel="noopener noreferrer">
            Open {name}
          </a>
        ) : null}
        <AdminLink isAdmin={status.isAdmin} />
      </Notice>
    );
  }
  if (status.state === "unlinked")
    return (
      <>
        <LinkMailbox status={status} />
        <AdminLink isAdmin={status.isAdmin} />
      </>
    );
  return <MailClient address={status.address} />;
}

function DisconnectButton({ mode }: { mode: string }) {
  const qc = useQueryClient();
  const off = useMutation({ mutationFn: () => mailCall(disconnectMailbox()), onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }) });
  return (
    <button
      type="button"
      className="ml-2 text-xs text-muted underline hover:text-fg disabled:opacity-40"
      disabled={off.isPending}
      title={mode === "microsoft365" ? "CROK deletes its stored Microsoft tokens. To also remove CROK's access at Microsoft, visit myapps.microsoft.com." : "CROK deletes the stored password."}
      onClick={() => {
        if (window.confirm("Disconnect this mailbox from CROK? CROK deletes its stored sign-in.")) off.mutate();
      }}
    >
      Disconnect
    </button>
  );
}

function LinkMailbox({ status }: { status: Extract<MailStatus, { state: "unlinked" }> }) {
  const { domain, canProvision, mode, loginWith } = status;
  // Proton Mail Bridge: the password is the Bridge-generated one, not the Proton account password.
  const bridge = mode === "imap" ? getProvider(status.provider)?.bridge : undefined;
  const bridgeWeb = bridge ? getProvider(status.provider)?.webAppUrl : undefined;
  const qc = useQueryClient();
  const [address, setAddress] = useState("");
  const [login, setLogin] = useState("");
  const [secret, setSecret] = useState("");
  const done = () => qc.invalidateQueries({ queryKey: ["mail"] });
  const create = useMutation({ mutationFn: () => mailCall(provisionMailbox()), onSuccess: done });
  const connect = useMutation({
    mutationFn: () => mailCall(connectMailbox({ data: { address, login: loginWith === "custom" ? login : undefined, secret } })),
    onSuccess: done,
  });
  const ms = useMutation({
    mutationFn: () => mailCall(startMicrosoftSignIn()),
    onSuccess: (r) => window.location.assign(r.url),
  });
  const err = (create.error ?? connect.error) as Error | null;
  const field = "mt-1 h-9 w-full rounded-sm border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-primary";
  if (mode === "microsoft365")
    return (
      <div className="max-w-xl rounded-md border border-border bg-raised p-4" data-testid="link-mailbox" data-mode={mode}>
        <p className="flex items-center gap-2 font-medium">
          <ShieldCheck className="size-4" aria-hidden /> Connect your Microsoft 365 mailbox
        </p>
        <p className="mt-1 text-sm text-muted">
          Sign in with your {domain ? `@${domain} ` : ""}work account at Microsoft. CROK never sees your password; it keeps an encrypted
          sign-in token that only works for your mail, and you can disconnect at any time.
        </p>
        <button
          type="button"
          className="mt-3 inline-flex h-9 items-center gap-2 rounded-sm bg-primary px-3 text-sm font-medium text-primary-fg disabled:opacity-40"
          disabled={ms.isPending}
          onClick={() => ms.mutate()}
        >
          <svg viewBox="0 0 21 21" className="size-4" aria-hidden>
            <rect x="1" y="1" width="9" height="9" fill="#f25022" />
            <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
            <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
            <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
          </svg>
          {ms.isPending ? "Opening Microsoft…" : "Sign in with Microsoft"}
        </button>
        {ms.error ? (
          isMailOffNetwork(ms.error) ? (
            <div className="mt-2"><HomeOnlyNotice /></div>
          ) : (
            <p className="mt-2 text-sm text-danger" role="alert">
              {(ms.error as Error).message}
            </p>
          )
        ) : null}
      </div>
    );
  return (
    <div className="grid max-w-3xl gap-4 md:grid-cols-2" data-testid="link-mailbox" data-mode={mode}>
      {canProvision ? (
        <div className="rounded-md border border-border bg-raised p-4">
          <p className="flex items-center gap-2 font-medium">
            <Mail className="size-4" aria-hidden /> Create my mailbox
          </p>
          <p className="mt-1 text-sm text-muted">
            CROK creates your @{domain} address and keeps its password sealed on the server. You never have to type it.
          </p>
          <button
            type="button"
            className="mt-3 inline-flex h-9 items-center gap-1 rounded-sm bg-primary px-3 text-sm font-medium text-primary-fg disabled:opacity-40"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? "Creating…" : "Create my mailbox"}
          </button>
        </div>
      ) : null}
      <form
        className="rounded-md border border-border bg-raised p-4"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate();
        }}
      >
        <p className="flex items-center gap-2 font-medium">
          <ShieldCheck className="size-4" aria-hidden /> {mode === "imap" ? "Connect your work mailbox" : "Connect an existing mailbox"}
        </p>
        <p className="mt-1 text-sm text-muted">
          {bridge
            ? bridge.passwordHint
            : mode === "imap"
              ? "Use your work email and its password. If your mail host uses two-step sign-in, create an app password there and use that. CROK stores it encrypted."
              : "Use the app password your administrator gave you."}
        </p>
        <label className="mt-3 block text-xs text-muted">
          {bridge ? "Proton address" : "Email address"}
          <input className={field} type="email" autoComplete="username" placeholder={domain ? `you@${domain}` : "you@company.com"} value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
        {loginWith === "custom" ? (
          <label className="mt-2 block text-xs text-muted">
            Mail username
            <input className={field} autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} />
          </label>
        ) : null}
        <div className="mt-2">
          <PasswordInput
            id="inbox-secret"
            label={bridge ? bridge.passwordLabel : mode === "imap" ? "Password or app password" : "App password"}
            autoComplete="current-password"
            maxLength={256}
            value={secret}
            onChange={setSecret}
          />
        </div>
        <button type="submit" className={cn(btn, "mt-3 h-9")} disabled={connect.isPending || !address || !secret}>
          {connect.isPending ? "Checking…" : "Connect"}
        </button>
        {bridgeWeb ? (
          <a className="mt-3 block text-xs text-muted underline underline-offset-2 hover:text-fg" href={bridgeWeb} target="_blank" rel="noopener noreferrer">
            Or open Proton Mail on the web
          </a>
        ) : null}
      </form>
      {err ? (
        <p className="text-sm text-danger md:col-span-2" role="alert">
          {mailErrorText(err)}
        </p>
      ) : null}
    </div>
  );
}

type ComposeState = { draft: ComposeDraft; title: string } | null;

function MailClient({ address }: { address: string }) {
  const qc = useQueryClient();
  const boxes = useQuery({ queryKey: ["mail", "boxes"], queryFn: () => mailCall(listMailboxes()), refetchInterval: 60_000 });
  const sorted = useMemo(() => sortBoxes(boxes.data ?? []), [boxes.data]);
  const boxesOffNetwork = boxes.isError && isMailOffNetwork(boxes.error);
  const [boxId, setBoxId] = useState<string | null>(null);
  const box = sorted.find((b) => b.id === boxId) ?? sorted.find((b) => b.role === "inbox") ?? sorted[0];
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [compose, setCompose] = useState<ComposeState>(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 300);
    return () => clearTimeout(t);
  }, [searchText]);
  useEffect(() => setPage(0), [box?.id, search]);

  const list = useQuery({
    queryKey: ["mail", "list", box?.id ?? null, search, page],
    queryFn: () => mailCall(listMessages({ data: { mailboxId: search ? undefined : box?.id, search: search || undefined, position: page * 50 } })),
    enabled: !!box,
    refetchInterval: 60_000,
  });

  const act = useMutation({
    mutationFn: (v: { ids: string[]; seen?: boolean; flagged?: boolean; moveTo?: string; destroy?: boolean }) =>
      mailCall(updateMessages({ data: v })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });

  const trash = sorted.find((b) => b.role === "trash");
  const archive = sorted.find((b) => b.role === "archive");
  const isSent = box?.role === "sent";
  const total = list.data?.total ?? 0;

  return (
    boxesOffNetwork ? (
      <HomeOnlyNotice />
    ) : (
    <div className="grid gap-4 md:grid-cols-[13rem_minmax(0,22rem)_minmax(0,1fr)]" data-testid="mail-client">
      <nav aria-label="Mail folders" className="flex flex-col gap-1">
        <button
          type="button"
          className="mb-2 inline-flex h-9 items-center justify-center gap-1 rounded-sm bg-primary px-3 text-sm font-medium text-primary-fg"
          onClick={() => setCompose({ draft: EMPTY_DRAFT, title: "New message" })}
        >
          <PenSquare className="size-4" aria-hidden /> Compose
        </button>
        {sorted.map((b) => (
          <button
            key={b.id}
            type="button"
            aria-current={b.id === box?.id ? "page" : undefined}
            onClick={() => {
              setBoxId(b.id);
              setOpenId(null);
              setSearchText("");
            }}
            className={cn(
              "flex h-8 items-center justify-between rounded-sm px-2 text-left text-sm hover:bg-raised",
              b.id === box?.id && !search && "bg-raised font-medium",
            )}
          >
            <span className="truncate">{(b.role && ROLE_LABEL[b.role]) || b.name}</span>
            {b.unread > 0 ? (
              <span className="ml-2 rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-fg" data-testid="unread-count">
                {b.unread}
              </span>
            ) : null}
          </button>
        ))}
        <p className="mt-3 truncate text-[11px] text-muted" title={address}>
          {address}
        </p>
      </nav>

      <section aria-label="Messages" className="min-w-0 rounded-md border border-border">
        <div className="border-b border-border p-2">
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-muted" aria-hidden />
            <input
              type="search"
              placeholder="Search mail"
              aria-label="Search mail"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              className="h-8 w-full rounded-sm border border-border bg-bg pl-7 pr-2 text-xs outline-none focus:border-primary"
            />
          </label>
          <p className="mt-1 text-[11px] text-muted">
            {search ? `Results for "${search}"` : box ? `${(box.role && ROLE_LABEL[box.role]) || box.name}` : ""}
            {list.data ? ` · ${total} message${total === 1 ? "" : "s"}` : ""}
          </p>
        </div>
        {list.isLoading ? (
          <p className="p-3 text-sm text-muted">Loading…</p>
        ) : list.isError ? (
          isMailOffNetwork(list.error) ? (
            <div className="p-3"><HomeOnlyNotice /></div>
          ) : (
            <p className="p-3 text-sm text-danger" role="alert">
              {(list.error as Error).message}
            </p>
          )
        ) : list.data && list.data.items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted">
            <LookArt kind={search ? "search" : "done"} />
            <InboxIcon className="size-6" aria-hidden />
            {search ? "Nothing matches that search." : "Nothing here."}
          </div>
        ) : (
          <ul className="max-h-[70vh] divide-y divide-border overflow-y-auto">
            {list.data?.items.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(m.id)}
                  className={cn(
                    "block w-full px-3 py-2 text-left hover:bg-raised",
                    openId === m.id && "bg-raised",
                  )}
                  data-unread={m.unread || undefined}
                >
                  <span className="flex items-center gap-2">
                    {m.unread ? <span className="inline-flex shrink-0 items-center gap-1" aria-label="Unread"><span className="size-2 rounded-full bg-primary" aria-hidden /><span className="text-[10px] font-semibold uppercase tracking-wide text-primary">New</span></span> : null}
                    <span className={cn("min-w-0 flex-1 truncate text-sm", m.unread && "font-semibold")}>
                      {who(m, isSent)}
                    </span>
                    {m.hasAttachment ? <Paperclip className="size-3 shrink-0 text-muted" aria-label="Has attachment" /> : null}
                    {m.flagged ? <Star className="size-3 shrink-0 fill-current text-warn" aria-label="Flagged" /> : null}
                    <span className="shrink-0 text-[11px] text-muted">{shortDate(m.receivedAt)}</span>
                  </span>
                  <span className={cn("block truncate text-xs", m.unread ? "text-fg" : "text-muted")}>
                    {m.subject || "(no subject)"}
                  </span>
                  <span className="block truncate text-[11px] text-muted">{m.preview}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {total > 50 ? (
          <div className="flex items-center justify-between border-t border-border p-2 text-xs">
            <button type="button" className={btn} disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              Newer
            </button>
            <span className="text-muted">
              {page * 50 + 1}–{Math.min(total, page * 50 + 50)} of {total}
            </span>
            <button type="button" className={btn} disabled={(page + 1) * 50 >= total} onClick={() => setPage((p) => p + 1)}>
              Older
            </button>
          </div>
        ) : null}
      </section>

      <section aria-label="Message" className="min-w-0">
        {compose ? (
          <Composer
            key={compose.title + compose.draft.subject}
            initial={compose.draft}
            title={compose.title}
            onClose={() => setCompose(null)}
            onSent={() => {
              setCompose(null);
              void qc.invalidateQueries({ queryKey: ["mail"] });
            }}
          />
        ) : openId ? (
          <Reader
            id={openId}
            me={address}
            onBack={() => setOpenId(null)}
            onReply={(d, t) => setCompose({ draft: d, title: t })}
            onTrash={(id) => {
              if (box?.role === "trash" || !trash) act.mutate({ ids: [id], destroy: true });
              else act.mutate({ ids: [id], moveTo: trash.id });
              setOpenId(null);
            }}
            onArchive={archive ? (id) => (act.mutate({ ids: [id], moveTo: archive.id }), setOpenId(null)) : undefined}
            onToggle={(id, patch) => act.mutate({ ids: [id], ...patch })}
          />
        ) : (
          <div className="hidden h-full min-h-48 flex-col items-center md:flex justify-center gap-2 rounded-md border border-dashed border-border p-8 text-sm text-muted">
            <MailOpen className="size-6" aria-hidden />
            Pick a message to read it.
          </div>
        )}
      </section>
    </div>
    )
  );
}

function Reader(props: {
  id: string;
  me: string;
  onBack: () => void;
  onReply: (d: ComposeDraft, title: string) => void;
  onTrash: (id: string) => void;
  onArchive?: (id: string) => void;
  onToggle: (id: string, patch: { seen?: boolean; flagged?: boolean }) => void;
}) {
  const qc = useQueryClient();
  const [allowRemote, setAllowRemote] = useState(false);
  useEffect(() => setAllowRemote(false), [props.id]);
  const q = useQuery({
    queryKey: ["mail", "msg", props.id, allowRemote],
    queryFn: () => mailCall(getMessage({ data: { id: props.id, allowRemote } })),
  });
  useEffect(() => {
    if (q.data) void qc.invalidateQueries({ queryKey: ["mail", "boxes"] });
  }, [q.data, qc]);
  if (q.isLoading) return <p className="text-sm text-muted">Opening…</p>;
  if (q.isError)
    return isMailOffNetwork(q.error) ? (
      <HomeOnlyNotice />
    ) : (
      <p className="text-sm text-danger" role="alert">
        {(q.error as Error).message}
      </p>
    );
  const m = q.data as OpenedMessage;
  const fmt = (l: { name: string | null; email: string }[]) => l.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(", ");
  return (
    <article className="rounded-md border border-border" data-testid="mail-reader">
      <div className="flex flex-wrap items-center gap-1 border-b border-border p-2">
        <button type="button" className={cn(btn, "md:hidden")} onClick={props.onBack}>
          <ChevronLeft className="size-3.5" aria-hidden /> Back
        </button>
        <button type="button" className={btn} onClick={() => props.onReply(replyDraft(m, props.me), "Reply")}>
          <Reply className="size-3.5" aria-hidden /> Reply
        </button>
        <button type="button" className={btn} onClick={() => props.onReply(replyDraft(m, props.me, true), "Reply all")}>
          <ReplyAll className="size-3.5" aria-hidden /> Reply all
        </button>
        <button type="button" className={btn} onClick={() => props.onReply(forwardDraft(m), "Forward")}>
          <Forward className="size-3.5" aria-hidden /> Forward
        </button>
        <span className="ml-auto flex gap-1">
          <button type="button" className={btn} title="Mark unread" onClick={() => props.onToggle(m.id, { seen: false })}>
            <Mail className="size-3.5" aria-hidden />
            <span className="sr-only">Mark unread</span>
          </button>
          <button type="button" className={btn} title={m.flagged ? "Unflag" : "Flag"} onClick={() => props.onToggle(m.id, { flagged: !m.flagged })}>
            <Star className={cn("size-3.5", m.flagged && "fill-current text-warn")} aria-hidden />
            <span className="sr-only">{m.flagged ? "Unflag" : "Flag"}</span>
          </button>
          {props.onArchive ? (
            <button type="button" className={btn} title="Archive" onClick={() => props.onArchive?.(m.id)}>
              <Archive className="size-3.5" aria-hidden />
              <span className="sr-only">Archive</span>
            </button>
          ) : null}
          <button type="button" className={cn(btn, "text-danger")} title="Delete" onClick={() => props.onTrash(m.id)}>
            <Trash2 className="size-3.5" aria-hidden />
            <span className="sr-only">Delete</span>
          </button>
        </span>
      </div>
      <header className="space-y-0.5 border-b border-border p-3">
        <h2 className="text-lg font-semibold">{m.subject || "(no subject)"}</h2>
        <p className="text-xs">
          <span className="text-muted">From </span>
          {fmt(m.from)}
        </p>
        <p className="text-xs">
          <span className="text-muted">To </span>
          {fmt(m.to)}
          {m.cc.length ? (
            <>
              <span className="text-muted"> · Cc </span>
              {fmt(m.cc)}
            </>
          ) : null}
        </p>
        <p className="text-[11px] text-muted">{new Date(m.receivedAt).toLocaleString()}</p>
      </header>
      {m.blockedImages > 0 && !allowRemote ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-raised px-3 py-2 text-xs" role="status">
          <ImageIcon className="size-3.5 text-muted" aria-hidden />
          {m.blockedImages} remote image{m.blockedImages === 1 ? " was" : "s were"} blocked to protect your privacy.
          <button type="button" className={cn(btn, "h-7")} onClick={() => setAllowRemote(true)}>
            Show images
          </button>
        </div>
      ) : null}
      {m.safeHtml ? (
        <iframe
          title="Message body"
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          srcDoc={m.safeHtml}
          className="h-[55vh] w-full bg-white"
          referrerPolicy="no-referrer"
        />
      ) : (
        <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap p-3 font-sans text-sm">{m.text}</pre>
      )}
      {m.attachments.filter((a) => !a.inline).length ? (
        <div className="flex flex-wrap gap-2 border-t border-border p-3">
          {m.attachments
            .filter((a) => !a.inline)
            .map((a) => (
              <AttachmentChip key={a.blobId} messageId={m.id} att={a} />
            ))}
        </div>
      ) : null}
    </article>
  );
}

function AttachmentChip({ messageId, att }: { messageId: string; att: { blobId: string; name: string; size: number; type: string } }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tooBig = att.size > MAIL_ATTACH_MAX;
  return (
    <span className="inline-flex flex-col">
      <button
        type="button"
        className={btn}
        disabled={busy || tooBig}
        title={tooBig ? `Over ${uploadMaxLabel()}: open it from a desktop mail app for now` : `Download ${att.name}`}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            const r = await mailCall(getAttachment({ data: { messageId, blobId: att.blobId } }));
            const bin = Uint8Array.from(atob(r.b64), (c) => c.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bin], { type: "application/octet-stream" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = r.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
          } catch (e) {
            setErr(mailErrorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Paperclip className="size-3.5" aria-hidden />
        <span className="max-w-48 truncate">{att.name}</span>
        <span className="text-muted">{bytes(att.size)}</span>
      </button>
      {err ? <span className="text-[11px] text-danger">{err}</span> : null}
    </span>
  );
}

function readB64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Could not read that file."));
    r.readAsDataURL(file);
  });
}

function Composer(props: { initial: ComposeDraft; title: string; onClose: () => void; onSent: () => void }) {
  const [d, setD] = useState(props.initial);
  const [bcc, setBcc] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [fwd, setFwd] = useState(props.initial.forwardAttachments);
  const input = useRef<HTMLInputElement>(null);
  const size = files.reduce((n, f) => n + f.size, 0);
  const send = useMutation({
    mutationFn: async () => {
      const uploads = await Promise.all(files.map(async (f) => ({ name: f.name, type: f.type, b64: await readB64(f) })));
      return mailCall(sendMessage({
        data: {
          to: d.to,
          cc: d.cc,
          bcc,
          subject: d.subject,
          text: d.text,
          inReplyTo: d.inReplyTo,
          references: d.references,
          forwardAttachments: fwd,
          uploads,
          source: d.source,
        },
      }));
    },
    onSuccess: props.onSent,
  });
  const field = "h-8 w-full rounded-sm border border-border bg-bg px-2 text-sm outline-none focus:border-primary";
  return (
    <form
      className="rounded-md border border-border"
      data-testid="mail-composer"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate();
      }}
    >
      <div className="flex items-center border-b border-border p-2">
        <h2 className="text-sm font-semibold">{props.title}</h2>
        <button type="button" className={cn(btn, "ml-auto")} onClick={props.onClose} aria-label="Close composer">
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      <div className="space-y-2 p-3">
        <label className="grid grid-cols-[3.5rem_1fr] items-center gap-2 text-xs text-muted">
          To
          <input className={field} value={d.to} onChange={(e) => setD({ ...d, to: e.target.value })} placeholder="name@example.com" />
        </label>
        <label className="grid grid-cols-[3.5rem_1fr] items-center gap-2 text-xs text-muted">
          Cc
          <input className={field} value={d.cc} onChange={(e) => setD({ ...d, cc: e.target.value })} />
        </label>
        <label className="grid grid-cols-[3.5rem_1fr] items-center gap-2 text-xs text-muted">
          Bcc
          <input className={field} value={bcc} onChange={(e) => setBcc(e.target.value)} />
        </label>
        <label className="grid grid-cols-[3.5rem_1fr] items-center gap-2 text-xs text-muted">
          Subject
          <input className={field} value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} />
        </label>
        <textarea
          aria-label="Message"
          className="h-64 w-full resize-y rounded-sm border border-border bg-bg p-2 text-sm outline-none focus:border-primary"
          value={d.text}
          onChange={(e) => setD({ ...d, text: e.target.value })}
        />
        {fwd.length || files.length ? (
          <div className="flex flex-wrap gap-2">
            {fwd.map((a) => (
              <span key={a.blobId} className={cn(btn, "cursor-default")}>
                <Paperclip className="size-3.5" aria-hidden /> {a.name}
                <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setFwd(fwd.filter((x) => x !== a))}>
                  <X className="size-3" aria-hidden />
                </button>
              </span>
            ))}
            {files.map((f, i) => (
              <span key={`${f.name}-${i}`} className={cn(btn, "cursor-default")}>
                <Paperclip className="size-3.5" aria-hidden /> {f.name} <span className="text-muted">{bytes(f.size)}</span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                  <X className="size-3" aria-hidden />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {size > MAIL_ATTACH_MAX ? (
          <p className="flex items-center gap-1 text-xs text-danger" role="alert">
            <AlertTriangle className="size-3.5" aria-hidden /> Attachments are limited to {uploadMaxLabel()} per message for now.
          </p>
        ) : null}
        {send.isError ? (
          <p className="text-xs text-danger" role="alert">
            {mailErrorText(send.error)}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <button
            type="submit"
            className="inline-flex h-9 items-center gap-1 rounded-sm bg-primary px-3 text-sm font-medium text-primary-fg disabled:opacity-40"
            disabled={send.isPending || size > MAIL_ATTACH_MAX}
          >
            <Send className="size-4" aria-hidden /> {send.isPending ? "Sending…" : "Send"}
          </button>
          <button type="button" className={cn(btn, "h-9")} onClick={() => input.current?.click()}>
            <Paperclip className="size-3.5" aria-hidden /> Attach
          </button>
          <input
            ref={input}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              setFiles([...files, ...Array.from(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </div>
      </div>
    </form>
  );
}
