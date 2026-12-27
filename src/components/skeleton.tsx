/** Placeholder rows. The block keeps its height so the page does not jump. */
export function ListSkeleton({ rows = 6, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div className="crok-skeleton" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="crok-skeleton-row" />
      ))}
    </div>
  );
}

export function DetailSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <div className="crok-skeleton" role="status" aria-busy="true" aria-label={label}>
      <div className="crok-skeleton-title" />
      <div className="crok-skeleton-block" />
    </div>
  );
}
