/**
 * Public careers HTML for the job feed. Strings only. The careers host
 * serves them without a session. Apply links leave the site.
 */
import { US_STATES, stateName } from "./recruit-core.ts";
import { postResumeControl } from "./seeker-resume-core.ts";
import {
  FEED_PAGE_SIZE,
  type FeedQuery,
  type PublicFeedCard,
  type Workplace,
  WORKPLACES,
  esc,
  feedPayText,
  jsonForScript,
  placeLabel,
  postedOnLabel,
  feedJobPostingJsonLd,
  validThroughFrom,
} from "./job-feed-core.ts";

const WORKPLACE_LABEL: Record<Workplace, string> = { onsite: "On site", hybrid: "Hybrid", remote: "Remote" };

export function feedPath(state: string): string {
  return state ? `/jobs/state/${state.toLowerCase()}` : "/jobs";
}

export function feedHref(path: string, q: FeedQuery, page = 1): string {
  const params = new URLSearchParams();
  if (q.q) params.set("q", q.q);
  if (q.city) params.set("city", q.city);
  if (q.category) params.set("category", q.category);
  if (q.remote) params.set("remote", q.remote);
  if (q.withinDays) params.set("within", String(q.withinDays));
  if (q.home && !path.startsWith("/jobs/state/")) params.set("home", "1");
  if (!path.startsWith("/jobs/state/") && q.state) params.set("state", q.state);
  if (page > 1) params.set("page", String(page));
  const s = params.toString();
  return s ? `${path}?${s}` : path;
}

/** Off by default: a disabled Coming soon control, not a link to signup. */
export function resumeCta(accept = false): string {
  return `<div class="card cta"><h2>Post your resume</h2><p>Employers search this site for people in all 50 states. Your name and phone stay hidden until you accept a contact request.</p><p>${postResumeControl(accept)}</p></div>`;
}

/** Quick jump for the states the owner marked. Every state page stays linked below. */
export function homeStatesHtml(priority: string[], active: boolean): string {
  if (!priority.length) return "";
  const names = priority.map((code) => stateName(code) || code);
  const label = names.length === 2 ? `${names[0]} and ${names[1]}` : names.join(", ");
  const each = priority.map((code) => `<a href="/jobs/state/${code.toLowerCase()}">${esc(stateName(code) || code)}</a>`).join(" · ");
  const all = active ? `<strong>Home states</strong>` : `<a href="/jobs?home=1">Home states (${esc(label)})</a>`;
  return `<p class="meta">${all} · ${each} · <a href="/jobs">All states</a></p>`;
}

export function feedFiltersHtml(q: FeedQuery, path: string, categories: string[], total: number): string {
  const stateOpts = US_STATES.map(([code, name]) => `<option value="${code}"${q.state === code ? " selected" : ""}>${esc(name)}</option>`).join("");
  const stateField = path.startsWith("/jobs/state/")
    ? ""
    : `<div><label for="state">State</label><select id="state" name="state"><option value="">All states</option>${stateOpts}</select></div>`;
  const remoteOpts = WORKPLACES.map((k) => `<option value="${k}"${q.remote === k ? " selected" : ""}>${WORKPLACE_LABEL[k]}</option>`).join("");
  const catOpts = categories.map((c) => `<option value="${esc(c)}"${q.category === c ? " selected" : ""}>${esc(c)}</option>`).join("");
  const within = [1, 7, 14, 30, 45].map((n) => `<option value="${n}"${q.withinDays === n ? " selected" : ""}>Last ${n} day${n === 1 ? "" : "s"}</option>`).join("");
  return `<form method="get" action="${esc(path)}" class="card filters" role="search">
<div><label for="q">Keyword</label><input type="search" id="q" name="q" maxlength="80" value="${esc(q.q)}" placeholder="Title, employer, or trade"></div>
${stateField}
<div><label for="city">City</label><input type="text" id="city" name="city" maxlength="80" value="${esc(q.city)}" placeholder="City"></div>
<div><label for="category">Category</label><select id="category" name="category"><option value="">Any</option>${catOpts}</select></div>
<div><label for="remote">Work place</label><select id="remote" name="remote"><option value="">Any</option>${remoteOpts}</select></div>
<div><label for="within">Posted within</label><select id="within" name="within"><option value="">Any time</option>${within}</select></div>
<div><button type="submit">Search</button></div>
</form>
<p class="meta">${total} listing${total === 1 ? "" : "s"}. <a href="${esc(path)}">Clear filters</a></p>`;
}

export function feedCardsHtml(cards: PublicFeedCard[]): string {
  if (!cards.length) return `<p>No listings match those filters.</p>`;
  return cards.map((card) => {
    const pay = feedPayText(card.payMin, card.payMax, card.payUnit);
    const posted = postedOnLabel(card.postedAt);
    return `<article class="card"><h2><a href="/jobs/listing/${card.id}">${esc(card.title)}</a></h2><p class="meta">${esc(card.employer)} · ${esc(placeLabel(card))}${card.category ? ` · ${esc(card.category)}` : ""}${pay ? ` · ${esc(pay)}` : ""}${posted ? ` · Posted ${esc(posted)}` : ""}</p><p>${esc(card.summary)}</p></article>`;
  }).join("\n");
}

export function feedPagerHtml(path: string, q: FeedQuery, total: number): string {
  const pages = Math.max(1, Math.ceil(total / FEED_PAGE_SIZE));
  if (pages < 2) return "";
  const prev = q.page > 1 ? `<a href="${esc(feedHref(path, q, q.page - 1))}">Previous</a>` : "<span>Previous</span>";
  const next = q.page < pages ? `<a href="${esc(feedHref(path, q, q.page + 1))}">Next</a>` : "<span>Next</span>";
  return `<nav class="meta" aria-label="Pages">${prev} · Page ${q.page} of ${pages} · ${next}</nav>`;
}

export function stateIndexHtml(active: readonly string[]): string {
  const on = new Set(active);
  const links = US_STATES.map(([code, name]) => {
    const href = `/jobs/state/${code.toLowerCase()}`;
    return on.has(code) ? `<a href="${href}">${esc(name)}</a>` : `<span>${esc(name)}</span>`;
  }).join(" · ");
  return `<p class="meta" aria-label="States">${links}</p>`;
}

export function feedDetailBody(card: PublicFeedCard, pageUrl: string, maxAgeDays: number, acceptResumes = false): { head: string; body: string } {
  const ld = feedJobPostingJsonLd(card, pageUrl, validThroughFrom(card.postedAt, maxAgeDays));
  const pay = feedPayText(card.payMin, card.payMax, card.payUnit);
  const posted = postedOnLabel(card.postedAt);
  const stateHref = card.state ? `/jobs/state/${card.state.toLowerCase()}` : "/jobs";
  const stateLink = card.state ? `<a href="${stateHref}">${esc(stateName(card.state) || card.state)}</a>` : `<a href="/jobs">All jobs</a>`;
  const head = `<script type="application/ld+json">${jsonForScript(ld)}</script><link rel="canonical" href="${esc(pageUrl)}">`;
  const body = `<p class="meta">${stateLink}</p>
<h1>${esc(card.title)}</h1>
<p class="meta">${esc(card.employer)} · ${esc(placeLabel(card))}${card.category ? ` · ${esc(card.category)}` : ""}${pay ? ` · ${esc(pay)}` : ""}${posted ? ` · Posted ${esc(posted)}` : ""}</p>
<div class="card"><p>${esc(card.summary || "See the employer site for the full posting.")}</p></div>
<p><a class="btn" href="${esc(card.applyUrl)}" rel="nofollow noopener noreferrer" target="_blank">Apply on employer site</a></p>
<p class="meta">CROK does not take this application. The link opens the employer's posting.</p>
${resumeCta(acceptResumes)}`;
  return { head, body };
}

export function companyJobsHtml(jobs: { href: string; title: string; company: string; meta: string }[]): string {
  if (!jobs.length) return "";
  const items = jobs.map((j) => `<div class="card"><h2><a href="${esc(j.href)}">${esc(j.title)}</a></h2><p class="meta">${esc(j.company)} · ${esc(j.meta)} · Apply on this site</p></div>`).join("\n");
  return `<h2>Jobs you can apply for here</h2>${items}`;
}
