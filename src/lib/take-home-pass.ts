import { passwordMismatch } from "./auth/password-match.ts";

/** The take-home passphrase is chosen here and must be typed twice before the pack is sealed. */
export function takeHomePassphrase(password: string, confirm: string): string {
  const mismatch = passwordMismatch(password, confirm);
  if (mismatch) throw new Error(mismatch);
  if (password.length < 8) throw new Error("Passphrase must be 8 characters or more");
  return password;
}
