import type { ReactNode } from "react";

/** Left job rail and right folder board each scroll. The page does not grow with the list. */
export function JobSplit({ list, detail }: { list: ReactNode; detail: ReactNode }) {
  return (
    <div className="mt-4 grid min-h-0 gap-4 lg:h-[calc(100dvh-var(--app-header,9rem)-12rem)] lg:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="max-h-[42vh] min-h-0 overflow-y-auto overscroll-contain rounded-xl border border-border lg:max-h-none">
        {list}
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain">{detail}</div>
    </div>
  );
}
