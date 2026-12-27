import type { FetchLike } from "./jmap";

/**
 * Stalwart management calls CROK needs to provision a mailbox. Uses the
 * `urn:stalwart:jmap` x:Account / x:Domain objects (Stalwart 0.16+), signed in
 * as a dedicated provisioning account (see ops/mail/RUNBOOK.md), never the
 * main administrator.
 * Docs: https://stalw.art/docs/ref/object/account/
 */

export type AdminConfig = {
  baseUrl: string;
  user: string;
  secret: string;
  headers?: Record<string, string>;
  fetch?: FetchLike;
};

type Inv = [string, Record<string, unknown>, string];

async function call(cfg: AdminConfig, calls: Inv[]): Promise<Inv[]> {
  const f = cfg.fetch ?? ((i: string, init?: RequestInit) => fetch(i, init));
  const auth = `Basic ${Buffer.from(`${cfg.user}:${cfg.secret}`, "utf8").toString("base64")}`;
  const res = await f(`${cfg.baseUrl.replace(/\/$/, "")}/jmap/`, {
    method: "POST",
    redirect: "manual",
    headers: { authorization: auth, "content-type": "application/json", ...(cfg.headers ?? {}) },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"], methodCalls: calls }),
  });
  if (!res.ok) throw new Error(`Mail admin request failed (${res.status}).`);
  const body = (await res.json()) as { methodResponses?: Inv[] };
  const out = body.methodResponses ?? [];
  const err = out.find(([n]) => n === "error");
  if (err) throw new Error(`Mail admin error: ${String(err[1].type ?? "unknown")}`);
  return out;
}

export async function findDomainId(cfg: AdminConfig, domain: string): Promise<string> {
  const r = await call(cfg, [
    ["x:Domain/query", {}, "q"],
    ["x:Domain/get", { "#ids": { resultOf: "q", name: "x:Domain/query", path: "/ids" }, properties: ["name"] }, "g"],
  ]);
  const list = (r.find(([, , t]) => t === "g")?.[1].list ?? []) as { id: string; name: string }[];
  const hit = list.find((d) => d.name.toLowerCase() === domain.toLowerCase());
  if (!hit) throw new Error(`The mail server does not serve ${domain} yet.`);
  return hit.id;
}

export type CreateResult = { ok: true; id: string } | { ok: false; taken: boolean; reason: string };

export async function createMailbox(
  cfg: AdminConfig,
  input: { domainId: string; localPart: string; displayName: string; secret: string; quotaBytes?: number },
): Promise<CreateResult> {
  const r = await call(cfg, [
    [
      "x:Account/set",
      {
        create: {
          a: {
            "@type": "User",
            name: input.localPart,
            domainId: input.domainId,
            description: input.displayName,
            credentials: { "0": { "@type": "Password", secret: input.secret } },
            roles: { "@type": "User" },
            permissions: { "@type": "Inherit" },
            quotas: input.quotaBytes ? { maxDiskQuota: input.quotaBytes } : {},
            aliases: {},
            memberGroupIds: {},
            encryptionAtRest: { "@type": "Disabled" },
          },
        },
      },
      "c",
    ],
  ]);
  const res = r.find(([, , t]) => t === "c")?.[1] ?? {};
  const created = (res.created as Record<string, { id: string }> | undefined)?.a;
  if (created) return { ok: true, id: created.id };
  const nc = (res.notCreated as Record<string, { type?: string; description?: string }> | undefined)?.a;
  const reason = nc?.description || nc?.type || "unknown";
  const taken = /exist|already|duplicate|unique|primaryKeyViolation/i.test(`${nc?.type} ${nc?.description}`);
  return { ok: false, taken, reason };
}

/** Find the domain on Stalwart, creating it if missing (hosted onboarding, after CROK verified ownership). */
export async function ensureDomain(cfg: AdminConfig, domain: string): Promise<string> {
  try {
    return await findDomainId(cfg, domain);
  } catch {
    const r = await call(cfg, [["x:Domain/set", { create: { d: { name: domain.toLowerCase() } } }, "c"]]);
    const created = (r.find(([, , t]) => t === "c")?.[1].created as Record<string, { id: string }> | undefined)?.d;
    if (!created) throw new Error(`The mail server would not add ${domain}.`);
    return created.id;
  }
}
