/**
 * Reviewed public ATS board tokens for the CROK Recruit job feed.
 * These are board slugs the employer already publishes. They are not secrets.
 * Checked 2026-10-28: each Greenhouse, Lever, and Ashby URL returned HTTP 200.
 * The KY/TN rows were checked again the same day and each one placed at least
 * one listing in Kentucky or Tennessee. jsonld rows are employer career
 * sitemaps whose robots.txt allows the crawl and whose pages publish JobPosting.
 * USAJOBS has no token; the adapter stays off until USAJOBS_API_KEY is set.
 * Disable a row in Recruit → Job feed if an employer asks to be left out.
 */

export type SeedBoard = {
  source: "greenhouse" | "lever" | "ashby" | "usajobs" | "jsonld";
  token: string;
  employer: string;
};

export const JOB_FEED_SEED: readonly SeedBoard[] = [
  { source: "greenhouse", token: "stripe", employer: "Stripe" },
  { source: "greenhouse", token: "cloudflare", employer: "Cloudflare" },
  { source: "greenhouse", token: "gitlab", employer: "GitLab" },
  { source: "greenhouse", token: "discord", employer: "Discord" },
  { source: "greenhouse", token: "databricks", employer: "Databricks" },
  { source: "greenhouse", token: "mongodb", employer: "MongoDB" },
  { source: "greenhouse", token: "elastic", employer: "Elastic" },
  { source: "greenhouse", token: "figma", employer: "Figma" },
  { source: "greenhouse", token: "reddit", employer: "Reddit" },
  { source: "greenhouse", token: "dropbox", employer: "Dropbox" },
  { source: "greenhouse", token: "pinterest", employer: "Pinterest" },
  { source: "greenhouse", token: "coinbase", employer: "Coinbase" },
  { source: "greenhouse", token: "airtable", employer: "Airtable" },
  { source: "greenhouse", token: "brex", employer: "Brex" },
  { source: "greenhouse", token: "affirm", employer: "Affirm" },
  { source: "greenhouse", token: "robinhood", employer: "Robinhood" },
  { source: "greenhouse", token: "scaleai", employer: "Scale AI" },
  { source: "greenhouse", token: "instacart", employer: "Instacart" },
  { source: "lever", token: "spotify", employer: "Spotify" },
  { source: "lever", token: "palantir", employer: "Palantir" },
  { source: "ashby", token: "linear", employer: "Linear" },
  { source: "ashby", token: "ramp", employer: "Ramp" },
  { source: "ashby", token: "notion", employer: "Notion" },
  { source: "ashby", token: "openai", employer: "OpenAI" },
  { source: "greenhouse", token: "vercel", employer: "Vercel" },
  { source: "ashby", token: "cursor", employer: "Cursor" },
  { source: "ashby", token: "ashby", employer: "Ashby" },
  { source: "usajobs", token: "", employer: "United States federal government" },
  { source: "greenhouse", token: "loenbro", employer: "Loenbro" },
  { source: "greenhouse", token: "enterprisesolutions", employer: "Enterprise Solutions" },
  { source: "greenhouse", token: "bertkeasp", employer: "Bertke Electric" },
  { source: "greenhouse", token: "dynamic-air-solutions", employer: "Dynamic Air Solutions" },
  { source: "greenhouse", token: "aec", employer: "Air Equipment Company" },
  { source: "greenhouse", token: "bmeasp", employer: "BME" },
  { source: "greenhouse", token: "ensafeinc", employer: "EnSafe" },
  { source: "greenhouse", token: "laskoproducts", employer: "Lasko Products" },
  { source: "greenhouse", token: "standardnuclearinc", employer: "Standard Nuclear" },
  { source: "greenhouse", token: "xai", employer: "xAI" },
  { source: "greenhouse", token: "nomnom", employer: "Nom Nom" },
  { source: "greenhouse", token: "avride", employer: "Avride" },
  { source: "greenhouse", token: "lathampool", employer: "Latham Pool" },
  { source: "greenhouse", token: "crescent", employer: "Crescent" },
  { source: "greenhouse", token: "waldensecurity", employer: "Walden Security" },
  { source: "greenhouse", token: "careerteam", employer: "Career Team" },
  { source: "greenhouse", token: "oklo", employer: "Oklo" },
  { source: "greenhouse", token: "kairospower", employer: "Kairos Power" },
  { source: "greenhouse", token: "brownhavenhomes", employer: "Brown Haven Homes" },
  { source: "ashby", token: "kunin", employer: "Kunin Technologies" },
  { source: "ashby", token: "hargrove", employer: "Hargrove" },
  { source: "jsonld", token: "https://faithtechnologies.wd1.myworkdayjobs.com/FTI_Electrician/siteMap.xml", employer: "Faith Technologies" },
  { source: "jsonld", token: "https://comfortsystemsusa.wd1.myworkdayjobs.com/Amteckcareers/siteMap.xml", employer: "Amteck" },
  { source: "jsonld", token: "https://comfortsystemsusa.wd1.myworkdayjobs.com/Corpcareers/siteMap.xml", employer: "Comfort Systems USA" },
  { source: "jsonld", token: "https://comfortsystemsusa.wd1.myworkdayjobs.com/EAScareers/siteMap.xml", employer: "Environmental Air Systems" },
  { source: "jsonld", token: "https://comfortsystemsusa.wd1.myworkdayjobs.com/SM_Lawrence/siteMap.xml", employer: "S.M. Lawrence" },
  { source: "jsonld", token: "https://comfortsystemsusa.wd1.myworkdayjobs.com/Ivey/siteMap.xml", employer: "Ivey Mechanical" },
  { source: "jsonld", token: "https://comfortsystemsusa.wd1.myworkdayjobs.com/CSUSAKY/siteMap.xml", employer: "Comfort Systems USA Kentucky" },
];
