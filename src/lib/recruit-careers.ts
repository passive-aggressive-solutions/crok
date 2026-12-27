import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { isSampleShop, validSlug } from "@/lib/careers-core";
import { noteChange } from "@/lib/changelog";
import { RECRUIT_NOT_READY, ctx } from "@/lib/recruit";
import { canManageStages } from "@/lib/recruit-core";

/** Recruit Admin settings for the company's public careers page (careers.crok.us.com/c/<slug>). */

export type CareersSettings = {
  ready: boolean;
  slug: string;
  companyName: string;
  website: string;
  enabled: boolean;
  showSample: boolean;
  sampleShop: boolean;
  publicUrl: string;
};

const base = () => (process.env.CAREERS_PUBLIC_URL?.trim() || "https://careers.crok.us.com").replace(/\/+$/, "");

async function admin(userId: string) {
  const c = await ctx(userId);
  if (!canManageStages(c.role)) throw new Error("Only a Recruit Admin can change the careers page.");
  const t = await c.sql.query<{ a: string | null }>(`select to_regclass('recruit_careers_site')::text as a`);
  return { ...c, careersReady: Boolean(t[0]?.a) };
}

export const getCareersSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CareersSettings> => {
    const c = await admin(context.userId);
    const sampleShop = isSampleShop(c.shopId);
    if (!c.careersReady) return { ready: false, slug: "", companyName: "", website: "", enabled: false, showSample: false, sampleShop, publicUrl: base() };
    const r = await c.sql.query<{ slug: string; company_name: string; website: string; enabled: boolean; show_sample: boolean }>(
      `select slug, company_name, website, enabled, coalesce(show_sample, false) as show_sample from recruit_careers_site where shop_id = $1`,
      [c.shopId],
    );
    const s = r[0];
    return {
      ready: true,
      slug: s?.slug ?? "",
      companyName: s?.company_name ?? "",
      website: s?.website ?? "",
      enabled: s?.enabled ?? false,
      showSample: Boolean(s?.show_sample),
      sampleShop,
      publicUrl: base(),
    };
  });

export const saveCareersSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({
    slug: z.string().max(41),
    companyName: z.string().max(120),
    website: z.string().max(200),
    enabled: z.boolean(),
    showSample: z.boolean().optional(),
  }))
  .handler(async ({ context, data }): Promise<CareersSettings> => {
    const c = await admin(context.userId);
    if (!c.careersReady) throw new Error(RECRUIT_NOT_READY);
    const slug = data.slug.trim().toLowerCase();
    if (!validSlug(slug)) throw new Error("Web name: 2–41 lowercase letters, numbers or dashes, starting with a letter or number.");
    if (!data.companyName.trim()) throw new Error("Enter the company name applicants will see.");
    const website = data.website.trim();
    if (website && !/^https:\/\/[^\s<>"]+$/i.test(website)) throw new Error("Website must start with https://");
    const taken = await c.sql.query<{ shop_id: string }>(`select shop_id from recruit_careers_site where slug = $1 and shop_id <> $2`, [slug, c.shopId]);
    if (taken[0]) throw new Error("That web name is taken. Pick another.");
    const sampleShop = isSampleShop(c.shopId);
    const showSample = sampleShop && data.showSample === true;
    await c.sql.query(
      `insert into recruit_careers_site (shop_id, slug, company_name, website, enabled, show_sample) values ($1,$2,$3,$4,$5,$6)
       on conflict (shop_id) do update set slug = $2, company_name = $3, website = $4, enabled = $5, show_sample = $6, updated_at = now()`,
      [c.shopId, slug, data.companyName.trim(), website, data.enabled, showSample],
    );
    await noteChange(context.userId, "recruit", `{who} ${data.enabled ? "turned on" : "updated"} the public careers page.`);
    return { ready: true, slug, companyName: data.companyName.trim(), website, enabled: data.enabled, showSample, sampleShop, publicUrl: base() };
  });
