/**
 * Password is the first factor for every account, unless the shop turned on passkey-only sign-in.
 * Once a person has a passkey, or the shop requires passkeys, the next step is the passkey.
 * The authenticator and a secure email link do not finish that sign-in.
 * A shop that requires passkeys and a person with none enrolls one before the desk opens.
 *
 * Passkey-only sign-in is a per-shop switch, off by default. An owner turns it on after step-up.
 * When it is on, a person who already has a passkey signs in with that passkey alone, and the
 * password is refused for them. A person with no passkey keeps the password, so nobody is locked out.
 * An account created without a password (passwordless owner enrollment at setup) also signs in
 * with its passkey alone. SMS is never a sign-in method.
 */

export type PasskeySecond = "passkey" | "enroll" | "authenticator";

export type PasskeyOffer = {
  /** This person already has a passkey. The login form says the next step is that passkey. */
  passkey: boolean;
  /** The password may be used. False only when passkey-first sign-in is open for this person. */
  password: boolean;
  /** One passkey: a second one can be added later in Settings. */
  backup: boolean;
  /** What may finish sign-in after the password. */
  second: PasskeySecond;
  /** This person may sign in with the passkey alone (no password). */
  passkeyFirst: boolean;
};

export type LoginStep = "passkey" | "totp" | "email" | "enroll";

export type PasskeyCounts = {
  passkeys: number;
  companyRequires: boolean;
  /** Shop switch: passkey-only sign-in. Missing means off. */
  passkeyOnly?: boolean;
  /** The account has a stored password. Missing means yes (every account had one before). */
  hasPassword?: boolean;
};

function passkeyCount(input: PasskeyCounts): number {
  return Math.max(0, Math.trunc(Number(input.passkeys) || 0));
}

/**
 * Passkey-first sign-in is open when this person has a passkey and either the shop turned on
 * passkey-only sign-in or the account has no password at all.
 */
export function passkeyFirstAllowed(input: PasskeyCounts): boolean {
  if (passkeyCount(input) === 0) return false;
  return input.passkeyOnly === true || input.hasPassword === false;
}

export function passkeySignInOffer(input: PasskeyCounts): PasskeyOffer {
  const count = passkeyCount(input);
  const enrolled = count > 0;
  const second: PasskeySecond = enrolled ? "passkey" : input.companyRequires ? "enroll" : "authenticator";
  const first = passkeyFirstAllowed(input);
  return {
    passkey: enrolled,
    password: !first,
    backup: count === 1,
    second,
    passkeyFirst: first,
  };
}

export const PASSKEY_ONLY_REFUSAL = "This account signs in with a passkey. Use Sign in with a passkey.";

/**
 * Null when the password may be tried. Refused only when passkey-first sign-in is open for this
 * person, so a person with no passkey is never refused here.
 */
export function passwordSignInRefusal(input: PasskeyCounts): string | null {
  return passkeySignInOffer(input).password ? null : PASSKEY_ONLY_REFUSAL;
}

/**
 * True when this password result and this next step finish sign-in.
 * An enrolled passkey accepts only the passkey. TOTP and email do not.
 * A refused password never finishes sign-in.
 */
export function signInCompletes(input: PasskeyCounts & {
  passwordOk: boolean;
  step: LoginStep;
}): boolean {
  if (!input.passwordOk) return false;
  if (passwordSignInRefusal(input)) return false;
  const second = passkeySignInOffer(input).second;
  if (second === "passkey") return input.step === "passkey";
  if (second === "enroll") return input.step === "enroll";
  return input.step === "totp";
}

/** Why an authenticator code cannot open the desk, or null when it still can. */
export function totpLoginRefusal(input: PasskeyCounts): string | null {
  const second = passkeySignInOffer(input).second;
  if (second === "authenticator") return null;
  if (second === "enroll") return "Add a passkey on this device before the desk opens.";
  return "Confirm with the passkey on this device.";
}

export const PASSKEY_RESET_AUDIT = "passkeys reset";

/**
 * Who may require shop passkeys or reset another person's passkeys.
 * Owner and developer are the gatekeepers. The admin role name is not.
 * Category access does not grant this: there is no passkey category.
 */
export function canManagePasskeys(me: { isOwner?: boolean; isDeveloper?: boolean; role?: string | null }): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = String(me.role ?? "").trim().toLowerCase();
  return role === "owner" || role === "developer";
}

/**
 * Who may turn passkey-only sign-in on or off: an owner only. A developer or an admin cannot.
 */
export function canSetPasskeyOnly(me: { isOwner?: boolean; role?: string | null }): boolean {
  if (me.isOwner) return true;
  return String(me.role ?? "").trim().toLowerCase() === "owner";
}

export const PASSKEY_ONLY_OWNER = "Only an owner can change passkey-only sign-in.";
