/**
 * CROK Vault mark: a vault door with a drawing sheet tucked behind it.
 * Same 24px box, stroke, and round caps as the lucide rail icons. Shape only, no color cue.
 */
export const VAULT_TITLE = "CROK Vault";

export function VaultIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      data-testid="vault-icon"
    >
      <path d="M14 3h4l3 3v9" />
      <path d="M18 3v3h3" />
      <rect x="3" y="7" width="14" height="14" rx="2" />
      <circle cx="10" cy="14" r="3" />
      <path d="M10 11v-1M10 18v-1M7 14H6M14 14h-1" />
      <path d="M4.5 21v1M15.5 21v1" />
    </svg>
  );
}
