/** Search, sort, and filters for the week-page job list. The choice is remembered per person. */

export type TimeJobRow = {
  key: string;
  id: number;
  number: string;
  name: string;
  client: string;
  status: string;
};

export type TimeJobSort = "number" | "name" | "recent";

export type TimeJobView = {
  query: string;
  sort: TimeJobSort;
  status: string;
  customer: string;
};

export const TIME_JOB_VIEW: TimeJobView = { query: "", sort: "number", status: "", customer: "" };

export function timeJobViewKey(userId: string): string {
  return `crok.time.jobs.v1:${userId.trim() || "this-browser"}`;
}

export function timeJobUsedKey(userId: string): string {
  return `crok.time.jobUsed.v1:${userId.trim() || "this-browser"}`;
}

export function readTimeJobView(raw: string | null): TimeJobView {
  if (!raw) return { ...TIME_JOB_VIEW };
  try {
    const parsed = JSON.parse(raw) as Partial<TimeJobView>;
    const sort = parsed.sort === "name" || parsed.sort === "recent" || parsed.sort === "number" ? parsed.sort : "number";
    return {
      query: typeof parsed.query === "string" ? parsed.query.slice(0, 80) : "",
      sort,
      status: typeof parsed.status === "string" ? parsed.status.slice(0, 40) : "",
      customer: typeof parsed.customer === "string" ? parsed.customer.slice(0, 120) : "",
    };
  } catch {
    return { ...TIME_JOB_VIEW };
  }
}

export function filterTimeJobs(
  jobs: readonly TimeJobRow[],
  view: TimeJobView,
  usedAt: Readonly<Record<string, number>> = {},
): TimeJobRow[] {
  const q = view.query.trim().toLowerCase();
  const rows = jobs.filter((job) => {
    if (view.status && job.status !== view.status) return false;
    if (view.customer && job.client !== view.customer) return false;
    if (!q) return true;
    return `${job.number} ${job.name} ${job.client}`.toLowerCase().includes(q);
  });
  rows.sort((a, b) => {
    if (view.sort === "name") {
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || a.number.localeCompare(b.number, undefined, { numeric: true });
    }
    if (view.sort === "recent") {
      return (usedAt[b.key] ?? 0) - (usedAt[a.key] ?? 0) || a.number.localeCompare(b.number, undefined, { numeric: true });
    }
    return a.number.localeCompare(b.number, undefined, { numeric: true });
  });
  return rows;
}
