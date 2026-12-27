/** Browser call for Security → Password. The server checks the match again. */
import { getBearerToken } from "./client.ts";
import { passwordMismatch } from "./password-match.ts";

export async function changeAccountPassword(input: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const mismatch = passwordMismatch(input.newPassword, input.confirmPassword);
  if (mismatch) return { ok: false, error: mismatch };
  const headers = new Headers({ "content-type": "application/json" });
  const bearer = getBearerToken();
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  let res: Response;
  try {
    res = await fetch("/api/auth/change-password", {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
        confirmPassword: input.confirmPassword,
        revokeOtherSessions: true,
      }),
    });
  } catch {
    return { ok: false, error: "Something went wrong. Try again." };
  }
  if (res.ok) return { ok: true };
  const data = (await res.json().catch(() => null)) as { message?: string } | null;
  return { ok: false, error: data?.message || "Could not change the password." };
}
