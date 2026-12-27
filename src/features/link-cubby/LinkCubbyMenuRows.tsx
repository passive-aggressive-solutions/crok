import { useSyncExternalStore } from "react";
import { linkCubbyMenuActions, subscribeLinkCubbyMenu } from "./menu-bridge";

/** Extra rows for a menu that does not use the shared ContextMenu. */
export function LinkCubbyMenuRows({
  wrap = "button",
  className,
  onDone,
}: {
  wrap?: "button" | "li";
  className?: string;
  onDone?: () => void;
}) {
  const actions = useSyncExternalStore(subscribeLinkCubbyMenu, linkCubbyMenuActions, () => []);
  if (!actions.length) return null;
  return (
    <>
      {actions.map((action) => {
        const button = (
          <button
            key={wrap === "button" ? action.id : undefined}
            type="button"
            role="menuitem"
            className={className}
            data-testid={action.id}
            onClick={() => {
              action.onSelect();
              onDone?.();
            }}
          >
            {action.label}
          </button>
        );
        if (wrap === "li") {
          return <li key={action.id}>{button}</li>;
        }
        return button;
      })}
    </>
  );
}
