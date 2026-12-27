/** Shared password match check. No I/O, safe for the browser and the server. */

export const PASSWORD_MISMATCH = "Passwords don't match";

/** Null when the two values are the same, including both empty. */
export function passwordMismatch(password: string, confirm: string): string | null {
  return password === confirm ? null : PASSWORD_MISMATCH;
}

/** Toggle state for a password field. Hidden until the person asks to show it. */
export function passwordFieldState(visible: boolean): {
  type: "password" | "text";
  label: "Show password" | "Hide password";
  pressed: boolean;
} {
  return visible
    ? { type: "text", label: "Hide password", pressed: true }
    : { type: "password", label: "Show password", pressed: false };
}
