/**
 * Better Auth's per-IP limiter. get-session is exempt: an office behind one
 * router polls it on every screen, and a 429 there is not a credential guess.
 * Sign-in, sign-up, password reset, and two-factor stay on short windows.
 * `false` skips the limiter for that path (Better Auth customRules).
 */
export const AUTH_RATE_LIMIT_RULES = {
  "/get-session": false as const,
  "/sign-in/*": { window: 10, max: 3 },
  "/sign-up/*": { window: 10, max: 3 },
  "/change-password": { window: 10, max: 3 },
  "/change-email": { window: 10, max: 3 },
  "/request-password-reset": { window: 60, max: 3 },
  "/send-verification-email": { window: 60, max: 3 },
  "/forget-password": { window: 60, max: 3 },
  "/forget-password/*": { window: 60, max: 3 },
  "/two-factor/*": { window: 10, max: 3 },
};

export const authRateLimit = {
  customRules: AUTH_RATE_LIMIT_RULES,
};
