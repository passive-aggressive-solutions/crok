import { MFA_STORE_KEY, readStored } from "../legacy-keys.ts";

/** The MFA pass this tab remembers (sessionStorage), or undefined on the server or when none is stored. */
export function rememberedMfaToken(): string | undefined {
  try {
    if (typeof sessionStorage === "undefined") return undefined;
    return readStored(sessionStorage, MFA_STORE_KEY) || undefined;
  } catch {
    return undefined;
  }
}
