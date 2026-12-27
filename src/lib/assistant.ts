import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { ALL_CATALOG, isAllCatalogs } from "@/lib/catalog-prefs";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import { normalizeModuleId } from "@/lib/modules";
import {
  helpModuleFor,
  DEFAULT_HELP_MODE,
  GLOBAL_HELP_MODULE,
  HELP_MODE_LABEL,
  HELP_MODES,
  helpModuleId,
  isHelpMode,
  levelToMode,
  modeToLevel,
  resolveHelpMode,
  type HelpMode,
} from "@/lib/help/help-mode";
import type { NudgeMood } from "@/lib/kettle-life";

export type AssistModule =
  | "estimate"
  | "material"
  | "manufacture"
  | "crok"
  | "diagnostics"
  | "expense"
  | "account"
  | "storage"
  | "chat"
  | "time"
  /** Screens with no context nudges (ME, Job, Apps, Reports, the shop desk…). */
  | "other";

export type AssistNext =
  | "catalog"
  | "search"
  | "finder"
  | "name"
  | "save"
  | "logo"
  | "terms"
  | "print"
  | "people"
  | "role"
  | null;

export type CatalogHint = {
  partNumber: string;
  description: string;
  partType: string;
};

export type AssistPageState = {
  catalogs?: string[];
  query?: string;
  emptyKit?: boolean;
  dirty?: boolean;
  note?: string;
  next?: AssistNext;
};

export function moduleFromPath(pathname: string): AssistModule {
  if (pathname.startsWith("/parts") || pathname.startsWith("/assemblies") || pathname.startsWith("/material")) return "material";
  if (pathname.startsWith("/manage") || pathname.startsWith("/desk")) return "crok";
  if (pathname.startsWith("/diagnostics")) return "diagnostics";
  if (pathname.startsWith("/scorecards")) return "estimate";
  if (pathname.startsWith("/expense")) return "expense";
  if (pathname.startsWith("/storage")) return "storage";
  if (pathname.startsWith("/chat")) return "chat";
  if (pathname.startsWith("/time")) return "time";
  if (pathname.startsWith("/account")) return "account";
  // Only real estimate screens get estimate nudges (was: everything else, so
  // ME, Job, Apps, Reports and the shop desk showed "Nothing is open…").
  return helpModuleFor(pathname) === "estimate" ? "estimate" : "other";
}

/**
 * Pick the line for a help mode. Noob gets the step-by-step line, Novice the
 * short one, Expert only the shortest and only when `important` (unsaved
 * changes, a part hidden in another catalog). Off gets nothing.
 */
function say(
  mode: HelpMode,
  short: string,
  _medium: string,
  novice: string,
  noob: string,
  important = false,
): { text: string; mood: NudgeMood } {
  let text = "";
  if (mode === "off") text = "";
  else if (mode === "noob") text = noob;
  else if (mode === "novice") text = novice;
  else text = important ? short : "";
  return { text, mood: text && important ? "warning" : null };
}

export function resolveNext(opts: {
  module: AssistModule;
  page: AssistPageState;
  hints: CatalogHint[];
  hasEstimate: boolean;
  printNudge: boolean;
}): AssistNext {
  if (opts.page.next) return opts.page.next;
  const catalogs = opts.page.catalogs ?? [];
  const q = (opts.page.query ?? "").trim();
  if (opts.module === "material" && catalogs.length === 0) return "catalog";
  if (opts.module === "material" && isAllCatalogs(catalogs) && q.length < 2) return "search";
  if (
    (opts.module === "material" || opts.module === "manufacture") &&
    catalogs.length > 0 &&
    !isAllCatalogs(catalogs) &&
    q.length >= 2 &&
    opts.hints.length
  ) {
    return "catalog";
  }
  if (opts.module === "manufacture" && opts.page.emptyKit) return "search";
  if (opts.printNudge && !opts.hasEstimate) return "finder";
  if (opts.module === "estimate" && !opts.hasEstimate) return "finder";
  if (opts.page.dirty) return "save";
  if (opts.module === "estimate" && opts.hasEstimate && opts.printNudge) return "print";
  return null;
}

/**
 * The context nudge for what is on screen right now (catalog not picked, part
 * hidden in another catalog, unsaved changes, nothing open…). Per-screen help
 * (purpose, steps, tips) lives in src/lib/help/screen-help.ts; this only covers
 * live page state and returns "" when there is nothing to say.
 */
export function assistantMessage(opts: {
  mode: HelpMode;
  module: AssistModule;
  page: AssistPageState;
  hints: CatalogHint[];
  hasEstimate: boolean;
  printNudge: boolean;
}): string {
  return assistantCue(opts).text;
}

/** Same lines as assistantMessage. Warning and proud are faces, not new copy. */
export function assistantNudgeMood(opts: {
  mode: HelpMode;
  module: AssistModule;
  page: AssistPageState;
  hints: CatalogHint[];
  hasEstimate: boolean;
  printNudge: boolean;
}): NudgeMood {
  return assistantCue(opts).mood;
}

export function assistantCue(opts: {
  mode: HelpMode;
  module: AssistModule;
  page: AssistPageState;
  hints: CatalogHint[];
  hasEstimate: boolean;
  printNudge: boolean;
}): { text: string; mood: NudgeMood } {
  const { mode, module, page, hints, hasEstimate, printNudge } = opts;
  if (mode === "off") return { text: "", mood: null };
  if (module === "diagnostics" && page.note) return { text: page.note, mood: null };

  const catalogs = page.catalogs ?? [];
  const q = (page.query ?? "").trim();
  const next = page.next ?? null;
  const noCatalog = module === "material" && catalogs.length === 0;
  const allOn = isAllCatalogs(catalogs);

  if (noCatalog) {
    return say(
      mode,
      "Select a price catalog — or All.",
      "",
      "Pick a price catalog, or All. All runs off search.",
      "Step 1: pick a price catalog, or All. Step 2: with All, type a part number or description. The list stays empty until you do.",
    );
  }

  if (module === "material" && allOn && q.length < 2) {
    return say(
      mode,
      "Search all price catalogs.",
      "",
      "All is on. Type at least 2 characters — the list runs off search.",
      "All price catalogs are on. Type a part number or description in Search, 2 characters or more. That keeps 10,000 parts off the screen.",
    );
  }

  if ((module === "material" || module === "manufacture") && q.length >= 2 && hints.length && !allOn) {
    const sample = hints[0];
    const control = module === "material" ? "Price catalog" : "Catalog";
    return say(
      mode,
      `${sample.partNumber} is in ${sample.partType}.`,
      "",
      `“${sample.partNumber}” is in ${sample.partType}. Add that catalog to see it.`,
      `That part is in ${sample.partType}, not ${catalogs.join(", ") || "the catalogs you have on"}. Add ${sample.partType} in ${control} to see ${sample.partNumber}.`,
      true,
    );
  }

  if (module === "crok" && next === "save") {
    return say(
      mode,
      "Save the role.",
      "",
      "Save, then Apply to push it onto everyone already on this role.",
      "Save the role first. Then click Apply so the people already on it pick up the change.",
      true,
    );
  }

  if (next === "search") {
    return say(mode, "", "", "Type a part and click a match to add it.", "Type 2 characters of a part in the catalog filter, then drag a match onto the kit or click Add.");
  }

  if (next === "finder" || (printNudge && !hasEstimate)) {
    return say(
      mode,
      "",
      "",
      "Nothing is open. Type in the finder or pick a row.",
      "Nothing is open yet. Click the finder and type a job number, name or client, then click the row.",
    );
  }

  if (next === "name") {
    return say(
      mode,
      "",
      "",
      "Enter a name, a customer, and this estimate due date.",
      "Enter a name, a customer, and this estimate due date. That numbers the estimate so files can attach.",
    );
  }

  if (next === "logo") {
    return say(mode, "", "", "No letterhead picked yet.", "Click a logo tile below. New proposals print with the one you pick.");
  }

  if (next === "save" || page.dirty) {
    return say(mode, "Unsaved changes.", "", "Unsaved changes. Save before you leave.", "You have unsaved changes. Click Save before you leave this page.", true);
  }

  if (next === "terms") {
    return say(mode, "", "", "No default terms yet.", "Open a terms sheet and click Set as default. New estimates use that one.");
  }

  if (next === "print" && hasEstimate) {
    const spoken = say(mode, "", "", "Ready to print.", "This estimate is ready. Print is in the tool row. Check Settings first if the letterhead should change.");
    return { text: spoken.text, mood: spoken.text ? "proud" : null };
  }

  return { text: "", mood: null };
}

let prefsReady = false;

/**
 * Lazy twin of migrations/0031_assistant_modes.sql (the app creates tables on
 * first use). Additive and idempotent; the old level column stays.
 */
async function ensureAssistant() {
  if (prefsReady) return;
  const sql = await getSql();
  await sql.query(`
    update assistant_prefs set mode = case
        when level <= 0 then 'off'
        when level <= 3 then 'expert'
        when level <= 7 then 'novice'
        else 'noob' end
     where mode is null
  `);
  prefsReady = true;
}

async function readModes(userId: string): Promise<Record<string, HelpMode>> {
  await ensureAssistant();
  const sql = await getSql();
  const rows = await sql.query<{ module_id: string; level: number; mode: string | null }>(
    `select module_id, level, mode from assistant_prefs where user_id = $1`,
    [userId],
  );
  const out: Record<string, HelpMode> = {};
  // Real module rows first, then legacy keys only where the module has no row.
  const sorted = [...rows].sort((a, b) => Number(helpModuleId(a.module_id) !== a.module_id) - Number(helpModuleId(b.module_id) !== b.module_id));
  for (const r of sorted) {
    const id = helpModuleId(normalizeModuleId(r.module_id));
    if (id in out) continue;
    out[id] = isHelpMode(r.mode) ? r.mode : levelToMode(Number(r.level));
  }
  return out;
}

/** The help mode for one module (module row, then the global row, then Noob). */
export const getAssistantMode = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ moduleId: z.string() }).parse(input))
  .handler(async ({ context, data }): Promise<HelpMode> => {
    const rows = await readModes(context.userId);
    return resolveHelpMode(rows, normalizeModuleId(data.moduleId));
  });

/** Every stored mode for the signed-in user, keyed by module ("*" = all modules). */
export const listAssistantModes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Record<string, HelpMode>> => readModes(context.userId));

export const setAssistantMode = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ moduleId: z.string().min(1).max(40), mode: z.enum(HELP_MODES) }).parse(input),
  )
  .handler(async ({ context, data }): Promise<HelpMode> => {
    await ensureAssistant();
    const sql = await getSql();
    const moduleId = data.moduleId === GLOBAL_HELP_MODULE ? GLOBAL_HELP_MODULE : helpModuleId(normalizeModuleId(data.moduleId));
    await sql.query(
      `insert into assistant_prefs (user_id, module_id, level, mode, animate)
       select $1, $2, $3, $4, coalesce(
         (select p.animate from assistant_prefs p where p.user_id = $1 order by case when p.module_id = $5 then 0 else 1 end limit 1),
         true)
       on conflict (user_id, module_id) do update set level = excluded.level, mode = excluded.mode`,
      [context.userId, moduleId, modeToLevel(data.mode), data.mode, GLOBAL_HELP_MODULE],
    );
    const where = moduleId === GLOBAL_HELP_MODULE ? "every" : `the ${moduleId}`;
    await noteChange(context.userId, "settings", `{who} set ${where} helper to ${HELP_MODE_LABEL[data.mode]}.`);
    return data.mode;
  });

/** "Use this everywhere": the global row wins, so per-module rows are cleared. */
export const setAssistantModeEverywhere = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ mode: z.enum(HELP_MODES) }).parse(input))
  .handler(async ({ context, data }): Promise<HelpMode> => {
    await ensureAssistant();
    const sql = await getSql();
    await sql.query(
      `with prior as (
         select coalesce(
           (select animate from assistant_prefs where user_id = $1 and module_id = $4 limit 1),
           (select animate from assistant_prefs where user_id = $1 limit 1),
           true
         ) as animate
       ),
       cleared as (
         delete from assistant_prefs where user_id = $1 and module_id <> $4
       )
       insert into assistant_prefs (user_id, module_id, level, mode, animate)
       select $1, $4, $2, $3, prior.animate from prior
       on conflict (user_id, module_id) do update
         set level = excluded.level, mode = excluded.mode, animate = assistant_prefs.animate`,
      [context.userId, modeToLevel(data.mode), data.mode, GLOBAL_HELP_MODULE],
    );
    await noteChange(context.userId, "settings", `{who} set every helper to ${HELP_MODE_LABEL[data.mode]}.`);
    return data.mode;
  });

/** Animate helper. Missing row means on, which is the column default. */
export const getHelperAnimate = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<boolean> => {
    await ensureAssistant();
    const sql = await getSql();
    const rows = await sql.query<{ animate: boolean }>(
      `select animate from assistant_prefs
        where user_id = $1
        order by case when module_id = $2 then 0 else 1 end
        limit 1`,
      [context.userId, GLOBAL_HELP_MODULE],
    );
    return rows[0] ? rows[0].animate !== false : true;
  });

export const setHelperAnimate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ animate: z.boolean() }).parse(input))
  .handler(async ({ context, data }): Promise<boolean> => {
    await ensureAssistant();
    const sql = await getSql();
    const updated = await sql.query<{ module_id: string }>(
      `update assistant_prefs set animate = $2 where user_id = $1 returning module_id`,
      [context.userId, data.animate],
    );
    if (!updated.length) {
      await sql.query(
        `insert into assistant_prefs (user_id, module_id, level, mode, animate)
         values ($1, $2, $3, $4, $5)
         on conflict (user_id, module_id) do update set animate = excluded.animate`,
        [context.userId, GLOBAL_HELP_MODULE, modeToLevel(DEFAULT_HELP_MODE), DEFAULT_HELP_MODE, data.animate],
      );
    }
    await noteChange(
      context.userId,
      "settings",
      data.animate ? "{who} turned helper animation on." : "{who} turned helper animation off.",
    );
    return data.animate;
  });

export type HelpSeen = { greeted: number; tour: number; hidden: boolean };

/** Per-screen memory for the signed-in user: greeting shown, tour done, hidden. */
export const listHelpSeen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Record<string, HelpSeen>> => {
    await ensureAssistant();
    const sql = await getSql();
    const rows = await sql.query<{ screen_id: string; greeted_version: number; tour_version: number; hidden: boolean }>(
      `select screen_id, greeted_version, tour_version, hidden from assistant_seen where user_id = $1`,
      [context.userId],
    );
    const out: Record<string, HelpSeen> = {};
    for (const r of rows) {
      out[r.screen_id] = { greeted: Number(r.greeted_version) || 0, tour: Number(r.tour_version) || 0, hidden: Boolean(r.hidden) };
    }
    return out;
  });

export const markHelpSeen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        screenId: z.string().min(1).max(80),
        greeted: z.number().int().min(0).optional(),
        tour: z.number().int().min(0).optional(),
        hidden: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }): Promise<HelpSeen> => {
    await ensureAssistant();
    const sql = await getSql();
    const rows = await sql.query<{ greeted_version: number; tour_version: number; hidden: boolean }>(
      `insert into assistant_seen (user_id, screen_id, greeted_version, tour_version, hidden)
       values ($1, $2, coalesce($3, 0), coalesce($4, 0), coalesce($5, false))
       on conflict (user_id, screen_id) do update set
         greeted_version = greatest(assistant_seen.greeted_version, coalesce($3, assistant_seen.greeted_version)),
         tour_version = greatest(assistant_seen.tour_version, coalesce($4, assistant_seen.tour_version)),
         hidden = coalesce($5, assistant_seen.hidden),
         updated_at = now()
       returning greeted_version, tour_version, hidden`,
      [context.userId, data.screenId, data.greeted ?? null, data.tour ?? null, data.hidden ?? null],
    );
    const r = rows[0];
    return { greeted: Number(r?.greeted_version) || 0, tour: Number(r?.tour_version) || 0, hidden: Boolean(r?.hidden) };
  });

export { DEFAULT_HELP_MODE };

export const hintOtherCatalogs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ q: z.string(), catalogs: z.array(z.string()) }).parse(input),
  )
  .handler(async ({ context, data }): Promise<CatalogHint[]> => {
    const q = data.q.trim();
    const catalogs = data.catalogs.filter((c) => c && c !== ALL_CATALOG);
    if (q.length < 2 || catalogs.length === 0) return [];
    const sql = await getSql();
    const like = `%${q}%`;
    const rows = await sql.query<{ part_number: string; description: string; part_type: string }>(
      `select part_number, description, coalesce(part_type, section) as part_type
       from parts
       where user_id = $1
         and coalesce(is_assembly, false) = false
         and coalesce(active, true) = true
         and coalesce(part_type, section) <> all($2::text[])
         and (part_number ilike $3 or description ilike $3 or coalesce(mfg_part,'') ilike $3)
       order by part_number
       limit 8`,
      [context.userId, catalogs, like],
    );
    return rows.map((r) => ({
      partNumber: r.part_number,
      description: r.description,
      partType: r.part_type,
    }));
  });
