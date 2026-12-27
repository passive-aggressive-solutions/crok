/**
 * Who an approval is routed to. The same rules as the queues:
 * timesheets and expenses (supervisor or the shop's levels),
 * purchases (the job's Project Manager or the shop's levels; Purchasing does not approve),
 * estimate sign-off (dollar bands, named people, owner fallback, no self sign-off).
 *
 * A role label counts, so a custom slug labeled "Project Manager" matches a band
 * that lists that role. Developer Test Mode is not an approver.
 */
import { approvalRule, type Approver, type Subject } from "./approvals-core.ts";
import { customLevelRule, type ApprovalLevel } from "./approval-levels.ts";
import { bandIndex, signoffRule, type Band } from "./estimate-signoff-core.ts";

export const APPROVAL_KINDS = ["timesheet", "receipt", "purchase", "estimate", "pto", "work_order", "ncr", "stock_adjust"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export type RoutePerson = {
  userId: string;
  role: string;
  roleLabel?: string;
  isOwner: boolean;
  isDeveloper: boolean;
  active: boolean;
  email: string;
  /** Owners and admins approve without this. Everyone else who is routed must have it. */
  isManager?: boolean;
};

export type RouteInput = {
  kind: ApprovalKind;
  people: readonly RoutePerson[];
  subjectUserId: string;
  supervisorUserId?: string | null;
  pmUserId?: string | null;
  payeeUserIds?: readonly string[];
  authors?: readonly (string | null | undefined)[];
  amount: number;
  levels: readonly ApprovalLevel[];
  legacyLevels: boolean;
  bands: readonly Band[];
  signoffOn: boolean;
};

function asApprover(person: RoutePerson): Approver {
  return {
    userId: person.userId,
    shopId: "",
    role: person.role,
    roleLabel: person.roleLabel,
    isOwner: person.isOwner,
    isDeveloper: person.isDeveloper,
    isManager: person.isManager,
  };
}

/** User ids who may act on this item, in the shop list they were given. */
export function routedApproverIds(input: RouteInput): string[] {
  if (input.kind === "work_order" || input.kind === "ncr" || input.kind === "stock_adjust") {
    const levels = [{ from: 0, roles: ["admin", "owner", "manufacturing_manager"], supervisor: false, pm: false }];
    return input.people
      .filter((person) => person.active && person.userId)
      .filter((person) => customLevelRule(levels, input.amount, asApprover(person), { userId: input.subjectUserId }, "timesheet").ok)
      .map((person) => person.userId);
  }
  if (input.kind === "estimate") {
    if (!input.signoffOn) return [];
    const idx = bandIndex([...input.bands], input.amount);
    if (idx < 0) return [];
    const authors = input.authors ?? [];
    return input.people
      .filter((person) => person.active && person.userId)
      .filter((person) => signoffRule([...input.bands], idx, {
        userId: person.userId,
        role: person.role,
        roleLabel: person.roleLabel,
        isOwner: person.isOwner,
        isManager: person.isManager,
      }, [...authors]).ok)
      .map((person) => person.userId);
  }
  const subject: Subject = {
    userId: input.subjectUserId,
    supervisorUserId: input.kind === "purchase" ? input.pmUserId ?? null : input.supervisorUserId ?? null,
    payeeUserIds: input.payeeUserIds,
  };
  const lane = input.kind === "timesheet" || input.kind === "pto" ? "timesheet" : input.kind === "purchase" ? "purchase" : "receipt";
  return input.people
    .filter((person) => person.active && person.userId)
    .filter((person) => {
      const actor = asApprover(person);
      if (input.kind === "purchase") {
        const pmSubject = { userId: input.subjectUserId, pmUserId: input.pmUserId ?? null, supervisorUserId: null, payeeUserIds: input.payeeUserIds };
        const rule = input.legacyLevels
          ? approvalRule(actor, { userId: input.subjectUserId, supervisorUserId: input.pmUserId ?? null, payeeUserIds: input.payeeUserIds })
          : customLevelRule(input.levels, input.amount, actor, pmSubject, "purchase");
        return rule.ok;
      }
      const rule = input.legacyLevels
        ? approvalRule(actor, subject)
        : customLevelRule(input.levels, input.amount, actor, subject, lane);
      return rule.ok;
    })
    .map((person) => person.userId);
}

export type ApprovalLink = { href: string; copyHref: string };

/** The real queue, and the read-only copy. The copy query never approves. */
export function approvalLinks(input: {
  kind: ApprovalKind;
  id?: number | null;
  userId?: string | null;
  weekStart?: string | null;
}): ApprovalLink {
  const tab = input.kind === "timesheet"
    ? "week"
    : input.kind === "receipt"
      ? "receipt"
      : input.kind === "purchase"
        ? "purchase"
        : input.kind === "pto"
          ? "pto"
          : input.kind === "work_order" || input.kind === "ncr" || input.kind === "stock_adjust"
            ? "shop"
            : "estimate";
  const href = `/approvals?tab=${tab}`;
  const q = new URLSearchParams({ copy: "1", tab, kind: input.kind });
  if (input.id != null) q.set("id", String(input.id));
  if (input.userId) q.set("who", input.userId);
  if (input.weekStart) q.set("week", input.weekStart.slice(0, 10));
  return { href, copyHref: `/approvals?${q.toString()}` };
}

export function isApprovalCopy(search: { copy?: string | null }): boolean {
  return search.copy === "1";
}

export function mailBodies(input: {
  phase: "request" | "approved" | "rejected" | "reopened";
  title: string;
  detail: string;
  href: string;
  copyHref: string;
}): { original: { subject: string; text: string }; copy: { subject: string; text: string } } {
  const lead = input.phase === "request"
    ? "This is waiting for approval."
    : input.phase === "approved"
      ? "This was approved."
      : input.phase === "rejected"
        ? "This was rejected."
        : "This was reopened.";
  const original = {
    subject: input.phase === "request" ? `Approval needed: ${input.title}` : `Approval ${input.phase}: ${input.title}`,
    text: `${lead}\n\n${input.title}\n${input.detail}\n\nOpen it: ${input.href}\n\nYou can act on it there only if it is yours to approve.`,
  };
  return {
    original,
    copy: {
      subject: `[Test copy] ${original.subject}`,
      text: `This is a test copy. You cannot approve it from this message.\n\n${lead}\n\n${input.title}\n${input.detail}\n\nRead it: ${input.copyHref}\n\nSign in with your own account. This link does not approve anything.`,
    },
  };
}
