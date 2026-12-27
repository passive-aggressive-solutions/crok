/** Placeholder for integrations that are switched off on the demo instance. */
export const demoBuild = import.meta.env.VITE_CROK_DEMO_MODE === "1";

export function DemoDisabled({ what }: { what: string }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-12 text-center">
      <p className="font-display text-lg font-semibold">{what}</p>
      <p className="mt-2 text-sm text-muted">Disabled in demo. This connects to real CROK hardware and services.</p>
    </div>
  );
}
