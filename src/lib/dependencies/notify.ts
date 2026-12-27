/**
 * One notice when a dependency goes down, and one when it recovers.
 * The same state is not sent again. A flap inside 30 minutes waits.
 */
import { createBanner } from "@/lib/banners-core";
import { DEPENDENCY_LABEL, DEPENDENCY_IDS, type DependencyId } from "./registry.ts";
import { NOTICE_COOLDOWN_MS, noticeDecision, type Probe } from "./effect.ts";
import { hearsDependencyNotice } from "./roles.ts";

type DepQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

type NoticeRow = { dependency_id: string; outage: boolean; notified_at: string | Date };

function isDependencyId(id: string): id is DependencyId {
  return (DEPENDENCY_IDS as readonly string[]).includes(id);
}

function copy(action: "notify-down" | "notify-up", label: string): { severity: "critical" | "info"; subject: string; text: string } {
  if (action === "notify-down") {
    return {
      severity: "critical",
      subject: `CROK: ${label} is not answering`,
      text: `${label} is not answering. Modules that need it are paused until it recovers. Open Diagnostics for the details.`,
    };
  }
  return {
    severity: "info",
    subject: `CROK: ${label} recovered`,
    text: `${label} is answering again. Paused modules can open.`,
  };
}

async function people(q: DepQuery, shopId: string): Promise<{ userId: string; email: string }[]> {
  const rows = await q<{ user_id: string; slug: string; label: string; rank: number | null; stored: boolean; email: string }>(
    `select e.user_id, e.role as slug, coalesce(r.label, '') as label, r.rank,
            (r.slug is not null) as stored,
            coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email
       from employees e
       left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
       left join "user" u on u.id = e.user_id
      where e.shop_id = $1
        and e.active is not false
        and coalesce(btrim(e.user_id), '') <> ''`,
    [shopId],
  );
  const seen = new Set<string>();
  const out: { userId: string; email: string }[] = [];
  for (const row of rows) {
    const seat = {
      slug: row.slug,
      label: row.label,
      rank: row.rank == null ? null : Number(row.rank),
      stored: Boolean(row.stored),
    };
    if (!hearsDependencyNotice(seat) || seen.has(row.user_id)) continue;
    seen.add(row.user_id);
    out.push({ userId: row.user_id, email: row.email });
  }
  return out;
}

export async function fanoutDependencyChanges(q: DepQuery, probes: readonly Probe[], now = Date.now()): Promise<void> {
  let shops: { shop_id: string }[] = [];
  try {
    shops = await q<{ shop_id: string }>(
      `select distinct shop_id from employees where coalesce(btrim(shop_id), '') <> ''`,
    );
  } catch {
    return;
  }
  let mailOn = false;
  try {
    const { resolveChannel } = await import("@/lib/system-mail.server");
    const channel = await resolveChannel("system");
    mailOn = channel.mode !== "off";
  } catch {
    mailOn = false;
  }
  for (const shop of shops) {
    const shopId = shop.shop_id;
    let prior: NoticeRow[] = [];
    try {
      prior = await q<NoticeRow>(
        `select dependency_id, outage, notified_at from dependency_notice where shop_id = $1`,
        [shopId],
      );
    } catch {
      continue;
    }
    const byId = new Map(prior.map((row) => [row.dependency_id, row]));
    const due: { id: DependencyId; action: "notify-down" | "notify-up" }[] = [];
    for (const item of probes) {
      if (!isDependencyId(item.id)) continue;
      const row = byId.get(item.id);
      const notifiedAt = row ? new Date(row.notified_at).getTime() : 0;
      const action = noticeDecision(row ? { outage: Boolean(row.outage), notifiedAt } : null, item.state, now, NOTICE_COOLDOWN_MS);
      if (action === "notify-down" || action === "notify-up") due.push({ id: item.id, action });
    }
    if (!due.length) continue;
    let roster: { userId: string; email: string }[] = [];
    try {
      roster = await people(q, shopId);
    } catch {
      roster = [];
    }
    for (const item of due) {
      const label = DEPENDENCY_LABEL[item.id];
      const body = copy(item.action, label);
      if (roster.length) {
        try {
          await createBanner(q, shopId, "crok-dependency", "CROK", {
            message: body.text,
            severity: body.severity,
            audience: "people",
            people: roster.map((person) => person.userId),
            startsAt: new Date(now).toISOString(),
            endsAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
            timesheet: false,
          });
        } catch (err) {
          console.error("[dependency]", err instanceof Error ? err.message : err);
        }
        if (mailOn) {
          const { sendSystemMail } = await import("@/lib/system-mail.server");
          const sent = new Set<string>();
          for (const person of roster) {
            const email = person.email.trim().toLowerCase();
            if (!email.includes("@") || sent.has(email)) continue;
            sent.add(email);
            await sendSystemMail("system", { to: person.email.trim(), subject: body.subject, text: body.text }, { shopId, logTag: "crok-dependency" }).catch(() => "logged" as const);
          }
        }
      }
      try {
        await q(
          `insert into dependency_notice (shop_id, dependency_id, outage, notified_at)
           values ($1, $2, $3, now())
           on conflict (shop_id, dependency_id) do update
             set outage = excluded.outage, notified_at = now()`,
          [shopId, item.id, item.action === "notify-down"],
        );
      } catch (err) {
        console.error("[dependency]", err instanceof Error ? err.message : err);
      }
    }
  }
}
