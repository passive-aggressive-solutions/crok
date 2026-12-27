/**
 * Row security for CROK Mail (migration 0279). Every mail statement runs in
 * its own transaction that first sets who is asking:
 *   crok.shop_id    the person's company
 *   crok.user_id    the person
 *   crok.mail_scope 'shop' only for the few company-wide steps (wide: true):
 *                   the hosted mailbox seat count and an admin's settings save
 *                   (a mode change forgets every mailbox link in the company).
 * Without these, the mail tables return no rows and refuse writes. Another
 * person's mailbox link is never visible on a normal path, including to the
 * company owner, admins, and the software owner.
 */
export type MailScope = { shopId: string; userId: string; wide?: boolean };

export const MAIL_SCOPE_SQL =
  "select set_config('crok.shop_id', $1, $4), set_config('crok.user_id', $2, $4), set_config('crok.mail_scope', $3, $4)";

export function mailScopeParams(scope: MailScope, local: boolean): [string, string, string, boolean] {
  return [String(scope.shopId ?? "").trim(), String(scope.userId ?? "").trim(), scope.wide ? "shop" : "", local];
}
