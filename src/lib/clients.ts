import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { cfAccessHeaders } from "@/lib/cf-access";

export type ClientRow = { id: string; number: string; name: string; company: string; phone: string; email: string };

const origin = "https://crm.crok.us.com";

// crm.crok.us.com/clients (the CRM container) answers only with this bearer token. Fail closed without it.
function crmHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = (process.env.CRM_TOKEN || "").trim();
  if (!token) throw new Error("CRM token (CRM_TOKEN) is not set on the desk.");
  return { ...extra, authorization: `Bearer ${token}`, ...cfAccessHeaders() };
}

export const listClients = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<ClientRow[]> => {
    const res = await fetch(`${origin}/clients`, { headers: crmHeaders({ accept: "application/json" }) });
    if (res.status === 401 || res.status === 403) throw new Error(`CRM refused the desk's token (${res.status}).`);
    // A CRM outage must be visible to the picker, not look like "no clients".
    if (!res.ok) throw new Error(`CRM answered ${res.status}.`);
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  });

export const addClient = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ name: z.string().min(1).max(200) }))
  .handler(async ({ data }): Promise<ClientRow | null> => {
    const res = await fetch(`${origin}/clients`, {
      method: "POST",
      headers: crmHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ name: data.name.trim() }),
    });
    if (res.status === 401 || res.status === 403) throw new Error(`CRM refused the desk's token (${res.status}).`);
    if (!res.ok) return null;
    return res.json();
  });
