import type { ReactNode } from "react";
import { formatMoney } from "@/lib/money";
import type { ObjectMode, ScreenObjectId } from "@/lib/screens";
import { useScreen } from "@/lib/use-access";

const MASK = "••••";

export function Reveal({
  screen,
  object: objectId,
  children,
  as = "span",
}: {
  screen: number;
  object: ScreenObjectId;
  children: ReactNode;
  as?: "span" | "div";
}) {
  const { mode } = useScreen(screen);
  const m = mode(objectId);
  const Tag = as;
  if (m === "mask") {
    return (
      <Tag className="select-none tracking-widest text-muted" title="Hidden for this role">
        {MASK}
      </Tag>
    );
  }
  return <Tag>{children}</Tag>;
}

export function RevealMoney({
  screen,
  amount,
  object = "COST",
  className,
}: {
  screen: number;
  amount: number;
  object?: ScreenObjectId;
  className?: string;
}) {
  const { mode } = useScreen(screen);
  const m: ObjectMode = mode(object);
  if (m === "mask") {
    return (
      <span className={className ?? "font-mono tabular-nums text-muted"} title="Hidden for this role">
        {MASK}
      </span>
    );
  }
  return <span className={className ?? "font-mono tabular-nums"}>{formatMoney(amount)}</span>;
}

export function RevealText({
  screen,
  object: objectId,
  value,
  empty = "—",
  className,
}: {
  screen: number;
  object: ScreenObjectId;
  value: string;
  empty?: string;
  className?: string;
}) {
  const { mode } = useScreen(screen);
  if (mode(objectId) === "mask") {
    return (
      <span className={className} title="Hidden for this role">
        {MASK}
      </span>
    );
  }
  return <span className={className}>{value || empty}</span>;
}

export function objectShown(mode: ObjectMode) {
  return mode === "show";
}
