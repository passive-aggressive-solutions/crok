/**
 * Public demo cards and the facts the signed-out page is allowed to count.
 * Industries match the built-in new-job list. No customer counts.
 */

/** Saved on this browser only. Not the signed-in desk theme. */
export const MARKETING_THEME_KEY = "crok.marketing-theme";

/**
 * Public demo signup path, or null while that route is not in the app.
 * Set this to the route the signup page owns, for example "/demo".
 * Cards then link there with ?industry=. Null keeps a disabled Coming soon
 * control. Do not add a public route from the marketing page.
 */
export const DEMO_SIGNUP_HREF: string | null = null;

/**
 * Built-in job industries. Industrial Controls leads the public list.
 * The set must match DEFAULT_CODES in industry-seeds-core.ts.
 */
export const DEMO_INDUSTRIES = [
  "Industrial Controls",
  "Electrical",
  "Mechanical",
  "HVAC",
  "Plumbing",
  "Fire Protection",
  "Low Voltage",
  "Civil / Site",
  "Concrete",
  "General",
] as const;

export type DemoIndustry = (typeof DEMO_INDUSTRIES)[number];

/** Major modules on the public bento, in desk order. */
export const FEATURED_MODULE_IDS = [
  "estimate",
  "job",
  "time",
  "material",
  "recruit",
  "storage",
  "chat",
  "report",
] as const;

export type FeaturedModuleId = (typeof FEATURED_MODULE_IDS)[number];

/** Public tile names. Status and summary still come from the module registry. */
export const FEATURED_TITLES: Record<FeaturedModuleId, string> = {
  estimate: "Estimating",
  job: "Jobs",
  time: "Time",
  material: "Purchasing",
  recruit: "Recruit",
  storage: "Sandbox",
  chat: "Chat",
  report: "Reports",
};

export const FEATURED_KICKERS: Record<FeaturedModuleId, string> = {
  estimate: "Bids",
  job: "Field",
  time: "Clock",
  material: "Purchase orders",
  recruit: "Careers board",
  storage: "File drop",
  chat: "Team",
  report: "Shop reports",
};

/** Password, then the authenticator. */
export const SIGN_IN_STEPS = 2;

/** Direct, overhead, profit, tax. */
export const TOTAL_LAYERS = 4;

/**
 * Default estimate tax, as a percent. Matches print_prefs.tax_pct 0.0825.
 * Jefferson County, Kentucky. A shop can change it.
 */
export const DEFAULT_TAX_PERCENT = 8.25;

/** Same-origin signup link for one industry, or null when signup is closed or the path is unsafe. */
export function demoIndustryHref(signupHref: string | null, industry: string): string | null {
  if (signupHref == null) return null;
  const trimmed = signupHref.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("://")
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed, "https://crok.us.com");
  } catch {
    return null;
  }
  if (url.origin !== "https://crok.us.com") return null;
  url.searchParams.set("industry", industry);
  return `${url.pathname}${url.search}`;
}
