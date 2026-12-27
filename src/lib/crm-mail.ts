// crok-private: mail. No AI path may import this file (scripts/ai-mail-guard.test.mjs).
/**
 * Email hook for CRM (placeholder, no mail is sent or read here).
 * CROK mail (PR #38) brings one MailAdapter per company in src/lib/mail/adapter.ts.
 * When it merges, implement CrmMailProvider on top of that adapter and return it from
 * crmMailProvider(); the client page's Email panel already reads CRM_MAIL_READY and will
 * list history for the account's contact addresses and open a composer.
 */
export type CrmMailMessage = { id: string; direction: "in" | "out"; from: string; to: string[]; subject: string; snippet: string; sentMs: number };

export type CrmMailProvider = {
  /** Messages to or from any of these addresses, newest first. */
  history(addresses: string[], limit: number): Promise<CrmMailMessage[]>;
  /** Send as the signed-in user; the caller logs it as a CRM activity. */
  send(input: { to: string[]; subject: string; body: string }): Promise<{ id: string }>;
};

export const CRM_MAIL_READY = false;

export function crmMailProvider(): CrmMailProvider | null {
  return null;
}
