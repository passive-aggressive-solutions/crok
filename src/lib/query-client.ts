import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { onMfaLapse } from "@/lib/auth/mfa-lapse";

/**
 * The app's one query client. The router builds it, so a navigation can warm
 * data before the next screen shows. One per request on the server, one for the tab in the browser.
 * The pass behind a page can lapse after it opened (12 hours, or revoked elsewhere).
 * Start the step-up instead of leaving "MFA required" in red.
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({ onError: onMfaLapse }),
    mutationCache: new MutationCache({ onError: onMfaLapse }),
  });
}
