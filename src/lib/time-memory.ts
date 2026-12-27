/** Remembers the last category and cost code used on each job, so the next entry is one keystroke. */
const KEY = "crok.time.lastByJob";
type Memory = Record<string, { codeId?: number; costCodeId?: number | null }>;

function read(): Memory {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(window.localStorage.getItem(KEY) || "{}") as Memory;
  } catch {
    return {};
  }
}

export function lastForJob(jobKey: string): { codeId?: number; costCodeId?: number | null } {
  return jobKey ? read()[jobKey] ?? {} : {};
}

export function rememberForJob(jobKey: string, value: { codeId?: number; costCodeId?: number | null }) {
  if (typeof window === "undefined" || !jobKey) return;
  const all = read();
  all[jobKey] = { ...all[jobKey], ...value };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage full or blocked: memory is a convenience only */
  }
}
