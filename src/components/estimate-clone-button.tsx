import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ToggleEvent } from "react";
import { Input } from "@/components/ui/input";
import { cloneEstimate } from "@/lib/estimate-clone";
import { cloneConfirmOk, copyEstimateName } from "@/lib/estimate-clone-core";
import { LAST_ESTIMATE_KEY } from "@/lib/legacy-keys";

import { placeAnchoredPanel } from "@/lib/ui/pane-frame";

function placePopover(anchor: HTMLElement, pop: HTMLElement, width: number) {
  placeAnchoredPanel(anchor, pop, width);
}

function remember(number: string) {
  try {
    sessionStorage.setItem(LAST_ESTIMATE_KEY, number);
  } catch {
    /* private mode */
  }
}

/** Clone sits on the estimate row. The dialog stays next to the button. */
export function EstimateCloneButton({ job }: { job: { number: string; name: string } }) {
  const popId = useId().replace(/:/g, "");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const yes = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const [message, setMessage] = useState("");
  const copyName = copyEstimateName(job.name);
  const save = useMutation({
    mutationFn: () => cloneEstimate({ data: { ref: job.number, confirm: typed } }),
    onSuccess: (next) => {
      setMessage("");
      setTyped("");
      pop.current?.hidePopover();
      qc.setQueryData(["job", next.number], next);
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      void qc.invalidateQueries({ queryKey: ["jobs-search"] });
      remember(next.number);
      void navigate({ to: "/jobs/$ref", params: { ref: next.number } });
    },
    onError: (err) => {
      setMessage(err instanceof Error && err.message ? err.message : "Could not clone this estimate.");
    },
  });
  useEffect(() => {
    function onScroll(event: Event) {
      const target = event.target instanceof Node ? event.target : null;
      const node = pop.current;
      if (!node?.matches(":popover-open")) return;
      if (target && node.contains(target)) return;
      node.hidePopover();
    }
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);

  function close() {
    pop.current?.hidePopover();
  }

  function onDialogKey(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close();
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={popId}
        className="h-7 w-full whitespace-nowrap rounded-sm border border-border px-1.5 text-xs text-muted hover:text-fg"
        data-testid="estimate-clone"
        data-gamepad-guard="destructive"
        aria-label={`Clone ${job.name || "estimate"}`}
        title="Clone"
      >
        Clone
      </button>
      <div
        ref={pop}
        id={popId}
        popover="auto"
        role="dialog"
        aria-label={`Clone ${job.name || "estimate"}`}
        data-testid="estimate-clone-pop"
        data-gamepad-guard="yes"
        className="fixed inset-auto m-0 w-auto max-w-[calc(100vw-1rem)] rounded-md border border-border bg-surface p-2 text-fg shadow-lg"
        onToggle={(event) => {
          const toggle = event as ToggleEvent<HTMLDivElement>;
          if (toggle.newState !== "open" || !btn.current) return;
          setTyped("");
          setMessage("");
          placePopover(btn.current, event.currentTarget, 288);
          queueMicrotask(() => yes.current?.focus());
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!cloneConfirmOk(typed) || save.isPending) return;
            save.mutate();
          }}
          onKeyDown={onDialogKey}
        >
          <p className="text-xs leading-snug">
            This creates '{copyName}' with a new estimate number. Estimates cannot be deleted.
          </p>
          <label className="mt-2 block text-[10px] text-muted">
            Type YES
            <Input
              ref={yes}
              className="mt-1 h-8 text-xs"
              aria-label="Type YES to clone"
              data-testid="estimate-clone-yes"
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          {message ? (
            <p className="mt-1 text-[10px] text-danger" role="alert">
              {message}
            </p>
          ) : null}
          <span className="mt-2 inline-flex gap-2">
            <button
              type="submit"
              className="text-xs text-fg disabled:text-muted"
              data-testid="estimate-clone-confirm"
              disabled={!cloneConfirmOk(typed) || save.isPending}
            >
              {save.isPending ? "Cloning…" : "Clone"}
            </button>
            <button type="button" className="text-xs text-muted" data-testid="estimate-clone-cancel" onClick={close}>
              Cancel
            </button>
          </span>
        </form>
      </div>
    </>
  );
}
