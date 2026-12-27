import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import { requireTables } from "@/lib/schema-ready";

export const ALL_CATALOG = "__all__";

export function isAllCatalogs(catalogs: string[]) {
  return catalogs.includes(ALL_CATALOG);
}

let ready = false;

async function ensurePrefs() {
  if (ready) return;
  const sql = await getSql();
  await requireTables((text, params) => sql.query(text, params), ["catalog_prefs"], "Catalog preferences");
  ready = true;
}

function parseCatalogs(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  const s = String(raw ?? "").trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s) as unknown;
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.map(String).map((x) => x.trim()).filter(Boolean))];
    }
  } catch {
    /* ignore */
  }
  return [];
}

export const getCatalogPrefs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ moduleId: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensurePrefs();
    const sql = await getSql();
    const rows = await sql<{ catalogs: string }>`
      select catalogs from catalog_prefs
      where user_id = ${context.userId} and module_id = ${data.moduleId}
      limit 1
    `;
    const parsed = parseCatalogs(rows[0]?.catalogs);
    return parsed.length ? parsed : [ALL_CATALOG];
  });

export const setCatalogPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        moduleId: z.enum(["material", "manufacture"]),
        catalogs: z.array(z.string()),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await ensurePrefs();
    const catalogs = [...new Set(data.catalogs.map((c) => c.trim()).filter(Boolean))];
    const sql = await getSql();
    await sql.query(
      `insert into catalog_prefs (user_id, module_id, catalogs)
       values ($1, $2, $3)
       on conflict (user_id, module_id) do update set catalogs = excluded.catalogs`,
      [context.userId, data.moduleId, JSON.stringify(catalogs)],
    );
    await noteChange(context.userId, "settings", `{who} changed ${data.moduleId} catalogs.`);
    return catalogs;
  });

export function useCatalogPrefs(moduleId: "material" | "manufacture") {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["catalog-prefs", moduleId],
    queryFn: () => getCatalogPrefs({ data: { moduleId } }),
    staleTime: 60_000,
  });
  const mut = useMutation({
    mutationFn: (catalogs: string[]) => setCatalogPrefs({ data: { moduleId, catalogs } }),
    onSuccess: (next) => {
      qc.setQueryData(["catalog-prefs", moduleId], next);
    },
  });

  function setCatalogs(next: string[]) {
    qc.setQueryData(["catalog-prefs", moduleId], next);
    mut.mutate(next);
  }

  return {
    catalogs: q.data ?? [],
    setCatalogs,
    ready: q.isSuccess,
  };
}
