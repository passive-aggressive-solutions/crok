export type SignInGateState = "pending" | "signed_in" | "signed_out";

export type SignInGateInput = {
  isPending: boolean;
  hasUser: boolean;
  /**
   * `unknown` is a get-session 429, 5xx, or network failure. That is not a
   * signed-out answer, so the gate keeps waiting instead of opening /login.
   */
  sessionError?: "none" | "unauthenticated" | "unknown";
};

export function resolveSignInGateState(
  input: SignInGateInput,
): SignInGateState {
  if (input.sessionError === "unknown") return "pending";
  if (input.isPending) return "pending";
  return input.hasUser ? "signed_in" : "signed_out";
}
