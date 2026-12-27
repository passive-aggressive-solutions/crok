export function failText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object") {
    const o = err as { message?: unknown; data?: { message?: unknown }; statusText?: unknown };
    if (typeof o.message === "string" && o.message.trim()) return o.message;
    if (typeof o.data?.message === "string" && o.data.message.trim()) return o.data.message;
    if (typeof o.statusText === "string" && o.statusText.trim()) return o.statusText;
  }
  return fallback;
}
