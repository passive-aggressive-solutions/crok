/**
 * Who the proposal is prepared for. Read from the shop's CRM at render time.
 * Published revisions snapshot lines and print settings, not the client record,
 * so a later edit in CRM shows on the next print.
 *
 * A link is an opportunity whose job number is this estimate, or exactly one
 * account whose name or client ref matches the estimate's client text.
 * Another shop's row never matches. Two matches is not a guess: the free-text
 * client name is used instead.
 */
import { clientKey } from "./crm-core.ts";
import type { Query } from "./crm-core.ts";

export type PartyAccount = {
  id: string;
  shopId: string;
  name: string;
  clientRef: string;
  phone: string;
  address: string;
};

export type PartyContact = {
  id: string;
  accountId: string;
  shopId: string;
  name: string;
  title: string;
  email: string;
  phone: string;
  mobile: string;
  sortOrder: number;
};

export type PartyOpp = {
  accountId: string;
  shopId: string;
  contactId: string | null;
  jobNumber: string;
};

export type PreparedParty = {
  name: string;
  contactName: string;
  title: string;
  addressLines: string[];
  phone: string;
  email: string;
  lines: string[];
};

export type ProposalPartyInput = {
  shopId: string;
  clientText: string;
  /** CRM account stored on the estimate. Wins over a name guess. Other shops never match. */
  accountId?: string | null;
  numbers: string[];
  accounts: PartyAccount[];
  contacts: PartyContact[];
  opps: PartyOpp[];
};

function clean(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

/** The block under Prepared for. Only stored values, each on its own line. */
export function preparedPartyLines(account: PartyAccount, contact: PartyContact | undefined): PreparedParty {
  const lines: string[] = [];
  const addressLines: string[] = [];
  const contactName = clean(contact?.name);
  const title = clean(contact?.title);
  if (contactName) lines.push(contactName);
  if (title) lines.push(title);
  for (const row of String(account.address ?? "").split(/\r?\n/)) {
    const line = row.trim();
    if (line) {
      lines.push(line);
      addressLines.push(line);
    }
  }
  const phone = clean(contact?.phone) || clean(contact?.mobile) || clean(account.phone);
  if (phone) lines.push(phone);
  const email = clean(contact?.email);
  if (email) lines.push(email);
  return { name: clean(account.name), contactName, title, addressLines, phone, email, lines };
}

/** Pick at most one account in this shop, then its contact. */
export function selectProposalParty(input: ProposalPartyInput): PreparedParty | null {
  const shop = clean(input.shopId);
  if (!shop) return null;
  const accounts = input.accounts.filter((a) => a.shopId === shop);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const numbers = new Set(input.numbers.map((n) => clean(n)).filter(Boolean));
  const opps = input.opps.filter((o) => o.shopId === shop && numbers.has(clean(o.jobNumber)) && byId.has(o.accountId));
  const oppAccountIds = [...new Set(opps.map((o) => o.accountId))];

  let account: PartyAccount | null = null;
  const linkedId = clean(input.accountId);
  if (linkedId) {
    account = accounts.find((row) => row.id === linkedId) ?? null;
    if (!account) return null;
  } else if (oppAccountIds.length === 1) {
    account = byId.get(oppAccountIds[0]) ?? null;
  } else if (oppAccountIds.length > 1) {
    return null;
  } else {
    const key = clientKey(input.clientText);
    if (!key) return null;
    const hits = accounts.filter((a) => {
      const name = clientKey(a.name);
      const ref = clientKey(a.clientRef);
      const both = clientKey(`${a.clientRef} ${a.name}`);
      return name === key || (ref !== "" && ref === key) || (ref !== "" && both === key);
    });
    if (hits.length !== 1) return null;
    account = hits[0];
  }
  if (!account) return null;
  const chosen = account;

  const contacts = input.contacts
    .filter((c) => c.shopId === shop && c.accountId === chosen.id && clean(c.name))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  const preferredIds = [
    ...new Set(opps.filter((o) => o.accountId === chosen.id && clean(o.contactId ?? "")).map((o) => o.contactId as string)),
  ];
  const preferred = preferredIds.length === 1 ? contacts.find((c) => c.id === preferredIds[0]) : undefined;
  return preparedPartyLines(account, preferred ?? contacts[0]);
}

type PartyRow = {
  id: string;
  shop_id: string;
  name: string;
  client_ref: string | null;
  phone: string | null;
  address: string | null;
  contact_id: string | null;
  contact_name: string | null;
  title: string | null;
  email: string | null;
  contact_phone: string | null;
  mobile: string | null;
  sort_order: number | string | null;
  opp_id: string | null;
  opp_contact_id: string | null;
  job_number: string | null;
};

/** Shop-scoped. $1 shop, $2 estimate numbers, $3 normalized client text, $4 stored CRM account id. */
export const PROPOSAL_PARTY_SQL = `
select a.id::text as id,
       a.shop_id,
       a.name,
       a.client_ref,
       a.phone,
       a.address,
       c.id::text as contact_id,
       c.name as contact_name,
       c.title,
       c.email,
       c.phone as contact_phone,
       c.mobile,
       c.sort_order,
       o.id::text as opp_id,
       o.contact_id::text as opp_contact_id,
       o.job_number
  from crm_accounts a
  left join crm_contacts c
    on c.account_id = a.id and c.shop_id = a.shop_id
  left join crm_opportunities o
    on o.account_id = a.id
   and o.shop_id = a.shop_id
   and btrim(o.job_number) <> ''
   and btrim(o.job_number) = any($2::text[])
 where a.shop_id = $1
   and (
     ($4 <> '' and a.id::text = $4)
     or o.id is not null
     or ($3 <> '' and lower(regexp_replace(btrim(a.name), '\\s+', ' ', 'g')) = $3)
     or ($3 <> '' and btrim(coalesce(a.client_ref, '')) <> ''
         and lower(regexp_replace(btrim(a.client_ref), '\\s+', ' ', 'g')) = $3)
     or ($3 <> '' and btrim(coalesce(a.client_ref, '')) <> ''
         and lower(regexp_replace(btrim(a.client_ref) || ' ' || btrim(a.name), '\\s+', ' ', 'g')) = $3)
   )`;

function num(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Load the linked CRM party. Returns null when nothing in this shop matches. */
export async function loadProposalParty(
  q: Query,
  input: { shopId: string; clientText: string; numbers: string[]; accountId?: string | null },
): Promise<PreparedParty | null> {
  const shopId = clean(input.shopId);
  if (!shopId) return null;
  const numbers = [...new Set(input.numbers.map((n) => clean(n)).filter(Boolean))];
  const accountId = clean(input.accountId);
  const rows = await q<PartyRow>(PROPOSAL_PARTY_SQL, [shopId, numbers, clientKey(input.clientText), accountId]);
  const accounts = new Map<string, PartyAccount>();
  const contacts = new Map<string, PartyContact>();
  const opps = new Map<string, PartyOpp>();
  for (const row of rows) {
    if (!accounts.has(row.id)) {
      accounts.set(row.id, {
        id: row.id,
        shopId: row.shop_id,
        name: row.name ?? "",
        clientRef: row.client_ref ?? "",
        phone: row.phone ?? "",
        address: row.address ?? "",
      });
    }
    if (row.contact_id && !contacts.has(row.contact_id)) {
      contacts.set(row.contact_id, {
        id: row.contact_id,
        accountId: row.id,
        shopId: row.shop_id,
        name: row.contact_name ?? "",
        title: row.title ?? "",
        email: row.email ?? "",
        phone: row.contact_phone ?? "",
        mobile: row.mobile ?? "",
        sortOrder: num(row.sort_order),
      });
    }
    if (row.opp_id && row.job_number && !opps.has(row.opp_id)) {
      opps.set(row.opp_id, {
        accountId: row.id,
        shopId: row.shop_id,
        contactId: row.opp_contact_id,
        jobNumber: row.job_number,
      });
    }
  }
  return selectProposalParty({
    shopId,
    clientText: input.clientText,
    accountId,
    numbers,
    accounts: [...accounts.values()],
    contacts: [...contacts.values()],
    opps: [...opps.values()],
  });
}
